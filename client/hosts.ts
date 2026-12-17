import type { ProviderSource, UsageBucket, UsageProvider, UsageSummary } from "../shared/usage.js";
import { PROVIDER_ORDER } from "./aggregate.js";

export type HostState = "ok" | "loading" | "offline" | "not-installed" | "incompatible" | "failed";

export interface HostUsage {
  serverId: string;
  label: string;
  state: HostState;
  summary?: UsageSummary;
  stale?: boolean;
  message?: string;
}

export interface MergedUsage {
  summary: UsageSummary | null;
  counted: readonly string[];
  skipped: readonly { serverId: string; provider: UsageProvider; duplicateOf: string }[];
}

const SOURCE_STATUS_RANK = { ok: 0, missing: 1, failed: 2 } satisfies Record<
  ProviderSource["status"],
  number
>;
const PRICING_STATUS_RANK = { fresh: 0, cached: 1, unavailable: 2 } satisfies Record<
  UsageSummary["pricing"]["status"],
  number
>;

export function orderHosts(
  hosts: readonly HostUsage[],
  localServerId: string | null | undefined,
): HostUsage[] {
  return [...hosts].sort(
    (left, right) =>
      Number(right.serverId === localServerId) - Number(left.serverId === localServerId) ||
      left.label.localeCompare(right.label),
  );
}

function addBucket(buckets: Map<string, UsageBucket>, entry: UsageBucket) {
  const key = `${entry.bucket}:${entry.provider}:${entry.model}`;
  const prior = buckets.get(key);
  if (!prior) {
    buckets.set(key, entry);
    return;
  }
  const totals = { ...prior.totals };
  const categoryCostUsd = { ...prior.categoryCostUsd };
  for (const field of Object.keys(totals) as (keyof typeof totals)[]) {
    totals[field] += entry.totals[field];
  }
  for (const field of Object.keys(categoryCostUsd) as (keyof typeof categoryCostUsd)[]) {
    categoryCostUsd[field] += entry.categoryCostUsd[field];
  }
  const speedCost = (left: number | undefined, right: number | undefined) =>
    left === undefined && right === undefined ? {} : { value: (left ?? 0) + (right ?? 0) };
  const fastCostUsd = speedCost(prior.fastCostUsd, entry.fastCostUsd);
  const ultrafastCostUsd = speedCost(prior.ultrafastCostUsd, entry.ultrafastCostUsd);
  const speedPremiumUsd = speedCost(prior.speedPremiumUsd, entry.speedPremiumUsd);
  buckets.set(key, {
    ...prior,
    totals,
    categoryCostUsd,
    costUsd: prior.costUsd + entry.costUsd,
    cacheSavingsUsd: prior.cacheSavingsUsd + entry.cacheSavingsUsd,
    ...(fastCostUsd.value === undefined ? {} : { fastCostUsd: fastCostUsd.value }),
    ...(ultrafastCostUsd.value === undefined
      ? {}
      : { ultrafastCostUsd: ultrafastCostUsd.value }),
    ...(speedPremiumUsd.value === undefined ? {} : { speedPremiumUsd: speedPremiumUsd.value }),
    records: prior.records + entry.records,
    unpricedRecords: prior.unpricedRecords + entry.unpricedRecords,
  });
}

function addSource(
  sources: Map<UsageProvider, ProviderSource>,
  source: ProviderSource,
  hostLabel: string,
) {
  const prior = sources.get(source.provider);
  const message = source.message ? `${hostLabel}: ${source.message}` : null;
  if (!prior) {
    sources.set(source.provider, { ...source, message });
    return;
  }
  sources.set(source.provider, {
    provider: source.provider,
    status:
      SOURCE_STATUS_RANK[source.status] > SOURCE_STATUS_RANK[prior.status]
        ? source.status
        : prior.status,
    sessions: prior.sessions + source.sessions,
    scannedFiles: prior.scannedFiles + source.scannedFiles,
    message: [prior.message, message].filter(Boolean).join("\n") || null,
  });
}

function duplicateProviders(
  sources: readonly ProviderSource[],
  serverId: string,
  storeOwners: Map<string, string>,
  skipped: MergedUsage["skipped"][number][],
): ReadonlySet<UsageProvider> {
  const duplicates = new Set<UsageProvider>();
  for (const { provider, storeId } of sources) {
    if (storeId === undefined) continue;
    const key = `${provider}:${storeId}`;
    const duplicateOf = storeOwners.get(key);
    if (duplicateOf === undefined) {
      storeOwners.set(key, serverId);
    } else {
      duplicates.add(provider);
      skipped.push({ serverId, provider, duplicateOf });
    }
  }
  return duplicates;
}

interface HostContribution {
  label: string;
  summary: UsageSummary;
}

function combineSummaries(contributions: readonly HostContribution[]): UsageSummary | null {
  const [first] = contributions;
  if (!first) return null;
  if (contributions.length === 1) return first.summary;

  const buckets = new Map<string, UsageBucket>();
  const sources = new Map<UsageProvider, ProviderSource>();
  let { pricing, readAt, scanDurationMs } = first.summary;
  for (const { summary, label } of contributions) {
    if (PRICING_STATUS_RANK[summary.pricing.status] > PRICING_STATUS_RANK[pricing.status]) {
      pricing = summary.pricing;
    }
    if (summary.readAt > readAt) readAt = summary.readAt;
    scanDurationMs = Math.max(scanDurationMs, summary.scanDurationMs);
    for (const entry of summary.buckets) addBucket(buckets, entry);
    for (const source of summary.sources) addSource(sources, source, label);
  }
  return {
    ...first.summary,
    pricing,
    readAt,
    scanDurationMs,
    buckets: [...buckets.values()],
    sources: PROVIDER_ORDER.flatMap((provider) => {
      const source = sources.get(provider);
      return source ? [source] : [];
    }),
  };
}

/** Host order sets duplicate precedence. Pass the result of orderHosts for local-first precedence. */
export function mergeHostUsage(
  hosts: readonly HostUsage[],
  selected: ReadonlySet<string>,
): MergedUsage {
  const counted: string[] = [];
  const contributions: HostContribution[] = [];
  const storeOwners = new Map<string, string>();
  const skipped: MergedUsage["skipped"][number][] = [];
  for (const host of hosts) {
    if (!selected.has(host.serverId) || host.state !== "ok" || !host.summary) continue;
    let summary = host.summary;
    const duplicates = duplicateProviders(summary.sources, host.serverId, storeOwners, skipped);
    if (duplicates.size > 0) {
      const buckets = summary.buckets.filter((entry) => !duplicates.has(entry.provider));
      const sources = summary.sources.filter((source) => !duplicates.has(source.provider));
      if (buckets.length === 0 && sources.length === 0) continue;
      summary = { ...summary, buckets, sources };
    }
    counted.push(host.serverId);
    contributions.push({ label: host.label, summary });
  }
  return { summary: combineSummaries(contributions), counted, skipped };
}
