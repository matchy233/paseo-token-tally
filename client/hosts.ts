import type { ActivityBucket } from "../shared/activity.js";
import type { ProviderSource, UsageBucket, UsageProvider, UsageSummary } from "../shared/usage.js";
import { PROVIDER_ORDER, sumBucketFigures } from "./aggregate.js";
import { type HostContribution, type SkippedProvider, withoutCopies } from "./copies.js";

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
  /** Each counted machine's own summary, without the usage another machine already holds. */
  contributions: readonly HostContribution[];
  counted: readonly string[];
  skipped: readonly SkippedProvider[];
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
  const { contributions: held, skipped } = withoutCopies(
    hosts.flatMap(({ serverId, label, state, summary }) =>
      selected.has(serverId) && state === "ok" && summary ? [{ serverId, label, summary }] : [],
    ),
  );
  const contributions = held.filter(
    ({ serverId, summary }) =>
      summary.buckets.length > 0 ||
      summary.sources.length > 0 ||
      !skipped.some((entry) => entry.serverId === serverId),
  );
  return {
    summary: combineSummaries(contributions),
    contributions,
    counted: contributions.map(({ serverId }) => serverId),
    skipped,
  };
}
