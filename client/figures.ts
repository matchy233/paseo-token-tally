import type { UsageProvider } from "../shared/usage.js";
import {
  type Amount,
  type MergedUsageSummary,
  metricValue,
  type ModelTotals,
  summarizeUsage,
  type UsageMetric,
  type UsageOverview,
} from "./aggregate.js";
import { type ActivitySummary, summarizeActivity } from "./activity.js";
import { type ProjectRow, projectBreakdown, sessionsKnown } from "./breakdown.js";
import { filterBuckets, narrowsSessions, NONE_KEY, type ScreenFilter } from "./screenFilter.js";

export interface ProjectAgentRow extends Amount {
  readonly key: string;
  readonly agentId: string;
  readonly serverId: string;
  readonly provider: UsageProvider;
  readonly title: string | null;
  readonly archived: boolean;
}

export interface ScreenFigures {
  readonly overview: UsageOverview;
  readonly projects: readonly ProjectRow[];
  readonly activity: ActivitySummary;
}

/** Everything the Cost and Tokens tabs show, after the screen filter. */
export function screenFigures(
  summary: MergedUsageSummary,
  periods: readonly string[],
  visible: ReadonlySet<UsageProvider>,
  filter: ScreenFilter,
): ScreenFigures {
  const filtered = { ...summary, buckets: filterBuckets(summary.buckets, filter) };
  return {
    overview: summarizeUsage(filtered, periods, visible, !narrowsSessions(filter)),
    projects: projectBreakdown(filtered, sessionsKnown(filter)),
    activity: summarizeActivity(summary, visible, filter),
  };
}

/** One model's share of what `screenFigures` shows: the figures of T3's model dialog. */
export function modelUsage(
  summary: MergedUsageSummary,
  periods: readonly string[],
  filter: ScreenFilter,
  model: Pick<ModelTotals, "provider" | "model">,
): UsageOverview {
  const buckets = filterBuckets(summary.buckets, filter).filter(
    (bucket) => bucket.provider === model.provider && bucket.model === model.model,
  );
  return summarizeUsage({ ...summary, buckets }, periods, new Set([model.provider]), false);
}

/** One project's share of what `screenFigures` shows, for its detail dialog. */
export function projectUsage(
  summary: MergedUsageSummary,
  periods: readonly string[],
  visible: ReadonlySet<UsageProvider>,
  filter: ScreenFilter,
  projectKey: string,
): UsageOverview {
  const buckets = filterBuckets(summary.buckets, filter).filter(
    (bucket) => (bucket.project ?? NONE_KEY) === projectKey,
  );
  return summarizeUsage({ ...summary, buckets }, periods, visible, false);
}

/** Per-agent usage totals inside a project, sorted descending by the active metric. */
export function projectAgents(
  summary: MergedUsageSummary,
  visible: ReadonlySet<UsageProvider>,
  filter: ScreenFilter,
  projectKey: string,
  metric: UsageMetric,
): ProjectAgentRow[] {
  const byAgent = new Map<
    string,
    {
      key: string;
      agentId: string;
      serverId: string;
      provider: UsageProvider;
      title: string | null;
      archived: boolean;
      costUsd: number;
      totalTokens: number;
    }
  >();
  for (const bucket of filterBuckets(summary.buckets, filter)) {
    if (!visible.has(bucket.provider)) continue;
    if ((bucket.project ?? NONE_KEY) !== projectKey) continue;
    if (!bucket.agent) continue;

    const existing = byAgent.get(bucket.agent);
    const totalTokens =
      bucket.totals.uncachedInputTokens +
      bucket.totals.cachedInputTokens +
      bucket.totals.cacheCreationTokens +
      bucket.totals.outputTokens;
    if (existing) {
      existing.costUsd += bucket.costUsd;
      existing.totalTokens += totalTokens;
      continue;
    }
    const meta = summary.agents[bucket.agent];
    const prefix = `${bucket.serverId}:`;
    const rawId =
      meta?.id ??
      (bucket.agent.startsWith(prefix) ? bucket.agent.slice(prefix.length) : bucket.agent);
    byAgent.set(bucket.agent, {
      key: bucket.agent,
      agentId: rawId,
      serverId: meta?.serverId ?? bucket.serverId,
      provider: bucket.provider,
      title: meta?.title ?? null,
      archived: meta?.archived ?? false,
      costUsd: bucket.costUsd,
      totalTokens,
    });
  }
  return [...byAgent.values()].sort(
    (left, right) =>
      metricValue(right, metric) - metricValue(left, metric) ||
      (left.title ?? left.agentId).localeCompare(right.title ?? right.agentId),
  );
}
