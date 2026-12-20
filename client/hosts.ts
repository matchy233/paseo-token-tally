import type { ActivityBucket } from "../shared/activity.js";
import type { ProviderSource, UsageBucket, UsageProvider, UsageSummary } from "../shared/usage.js";
import { PROVIDER_ORDER, sumBucketFigures } from "./aggregate.js";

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
  buckets.set(key, { ...prior, ...sumBucketFigures(prior, entry) });
}

function addActivityBucket(buckets: Map<string, ActivityBucket>, entry: ActivityBucket) {
  const key = `${entry.bucket}:${entry.provider}:${entry.kind}:${entry.namespace ?? ""}:${entry.name}`;
  const prior = buckets.get(key);
  if (!prior) {
    buckets.set(key, entry);
    return;
  }
  const durationMs =
    prior.durationMs === undefined && entry.durationMs === undefined
      ? undefined
      : (prior.durationMs ?? 0) + (entry.durationMs ?? 0);
  const durationCount =
    prior.durationCount === undefined && entry.durationCount === undefined
      ? undefined
      : (prior.durationCount ?? 0) + (entry.durationCount ?? 0);
  const estInputTokens =
    prior.estInputTokens === undefined && entry.estInputTokens === undefined
      ? undefined
      : (prior.estInputTokens ?? 0) + (entry.estInputTokens ?? 0);
  const estOutputTokens =
    prior.estOutputTokens === undefined && entry.estOutputTokens === undefined
      ? undefined
      : (prior.estOutputTokens ?? 0) + (entry.estOutputTokens ?? 0);
  buckets.set(key, {
    ...prior,
    calls: prior.calls + entry.calls,
    errors: prior.errors + entry.errors,
    ...(durationMs === undefined ? {} : { durationMs }),
    ...(durationCount === undefined ? {} : { durationCount }),
    ...(estInputTokens === undefined ? {} : { estInputTokens }),
    ...(estOutputTokens === undefined ? {} : { estOutputTokens }),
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
  const activityBuckets = new Map<string, ActivityBucket>();
  let hasActivity = false;
  const sources = new Map<UsageProvider, ProviderSource>();
  let { pricing, readAt, scanDurationMs } = first.summary;
  for (const { summary, label } of contributions) {
    if (PRICING_STATUS_RANK[summary.pricing.status] > PRICING_STATUS_RANK[pricing.status]) {
      pricing = summary.pricing;
    }
    if (summary.readAt > readAt) readAt = summary.readAt;
    scanDurationMs = Math.max(scanDurationMs, summary.scanDurationMs);
    for (const entry of summary.buckets) addBucket(buckets, entry);
    if (summary.activityBuckets !== undefined) {
      hasActivity = true;
      for (const entry of summary.activityBuckets) addActivityBucket(activityBuckets, entry);
    }
    for (const source of summary.sources) addSource(sources, source, label);
  }
  return {
    ...first.summary,
    pricing,
    readAt,
    scanDurationMs,
    buckets: [...buckets.values()],
    ...(hasActivity ? { activityBuckets: [...activityBuckets.values()] } : {}),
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
      const activityBuckets = summary.activityBuckets?.filter(
        (entry) => !duplicates.has(entry.provider),
      );
      const sources = summary.sources.filter((source) => !duplicates.has(source.provider));
      if (buckets.length === 0 && sources.length === 0) continue;
      summary = {
        ...summary,
        buckets,
        ...(activityBuckets === undefined ? {} : { activityBuckets }),
        sources,
      };
    }
    counted.push(host.serverId);
    contributions.push({ label: host.label, summary });
  }
  return { summary: combineSummaries(contributions), counted, skipped };
}
