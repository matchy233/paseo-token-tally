import type { UsageProvider } from "../shared/usage.js";
import { type ActivitySummary, summarizeActivity } from "./activity.js";
import {
  type MergedUsageSummary,
  type ModelTotals,
  summarizeUsage,
  type UsageOverview,
} from "./aggregate.js";
import { type Amount, amountOf, groupBy, metricValue, type UsageMetric } from "./amounts.js";
import { type ProjectRow, projectBreakdown, sessionsKnown } from "./breakdown.js";
import {
  filterBuckets,
  narrowsSessions,
  NONE_KEY,
  type ScreenFilter,
  visibleProviders,
} from "./screenFilter.js";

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
  filter: ScreenFilter,
): ScreenFigures {
  const filtered = { ...summary, buckets: filterBuckets(summary.buckets, filter) };
  const visible = visibleProviders(filter);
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
  shown: Pick<ModelTotals, "provider" | "model">,
): UsageOverview {
  const buckets = filterBuckets(summary.buckets, filter).filter(
    ({ provider, model }) => provider === shown.provider && model === shown.model,
  );
  return summarizeUsage({ ...summary, buckets }, periods, new Set([shown.provider]), false);
}

const projectBuckets = (summary: MergedUsageSummary, filter: ScreenFilter, projectKey: string) =>
  filterBuckets(summary.buckets, filter).filter(
    ({ project }) => (project ?? NONE_KEY) === projectKey,
  );

/** One project's share of what `screenFigures` shows, for its detail dialog. */
export function projectUsage(
  summary: MergedUsageSummary,
  periods: readonly string[],
  filter: ScreenFilter,
  projectKey: string,
): UsageOverview {
  const buckets = projectBuckets(summary, filter, projectKey);
  return summarizeUsage({ ...summary, buckets }, periods, visibleProviders(filter), false);
}

/** Per-agent usage totals inside a project, sorted descending by the active metric. */
export function projectAgents(
  summary: MergedUsageSummary,
  filter: ScreenFilter,
  projectKey: string,
  metric: UsageMetric,
): ProjectAgentRow[] {
  const byAgent = groupBy(projectBuckets(summary, filter, projectKey), ({ agent }) => agent);
  return [...byAgent]
    .flatMap(([key, buckets]) => {
      if (!key) return [];
      const { serverId, provider } = buckets[0]!;
      const agent = summary.agents[key];
      return [
        {
          key,
          agentId: agent?.id ?? key.slice(serverId.length + 1),
          serverId,
          provider,
          title: agent?.title ?? null,
          archived: agent?.archived ?? false,
          ...amountOf(buckets),
        },
      ];
    })
    .sort(
      (left, right) =>
        metricValue(right, metric) - metricValue(left, metric) ||
        (left.title ?? left.agentId).localeCompare(right.title ?? right.agentId),
    );
}
