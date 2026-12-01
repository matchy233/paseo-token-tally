import type { UsageProvider } from "../shared/usage.js";
import {
  type MergedUsageSummary,
  type ModelTotals,
  summarizeUsage,
  type UsageOverview,
} from "./aggregate.js";
import {
  type AgentRow,
  agentBreakdown,
  type ProjectRow,
  projectBreakdown,
  sessionsKnown,
} from "./breakdown.js";
import { filterBuckets, narrowsSessions, type ScreenFilter } from "./screenFilter.js";

export interface ScreenFigures {
  readonly overview: UsageOverview;
  readonly projects: readonly ProjectRow[];
  readonly agents: readonly AgentRow[];
}

/** Everything the Cost and Tokens tabs show, after the screen filter. */
export function screenFigures(
  summary: MergedUsageSummary,
  periods: readonly string[],
  visible: ReadonlySet<UsageProvider>,
  filter: ScreenFilter,
): ScreenFigures {
  const filtered = { ...summary, buckets: filterBuckets(summary.buckets, filter) };
  const known = sessionsKnown(filter);
  return {
    overview: summarizeUsage(filtered, periods, visible, !narrowsSessions(filter)),
    projects: projectBreakdown(filtered, known),
    agents: agentBreakdown(filtered, known),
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
