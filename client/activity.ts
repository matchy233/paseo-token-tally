import type { ActivityKind } from "../shared/activity.js";
import type { UsageProvider } from "../shared/usage.js";
import { type MergedActivityBucket, type MergedUsageSummary, PROVIDER_ORDER } from "./aggregate.js";
import { groupBy, share, sums } from "./amounts.js";
import { isShown, NONE_KEY, type ScreenFilter } from "./screenFilter.js";

export type ActivityKindFilter = "all" | ActivityKind;
export type ActivitySortBy = "calls" | "tokens";

export const ACTIVITY_KIND_ORDER: readonly ActivityKind[] = ["tool", "skill", "mcp", "subagent"];

export const ACTIVITY_KIND_LABELS: Record<ActivityKind, string> = {
  tool: "Tools",
  skill: "Skills",
  mcp: "MCP",
  subagent: "Subagents",
};

export const ACTIVITY_KIND_SINGULAR: Record<ActivityKind, string> = {
  tool: "Tool",
  skill: "Skill",
  mcp: "MCP",
  subagent: "Subagent",
};

interface ActivityCounts {
  readonly calls: number;
  readonly errors: number;
  readonly estInputTokens: number;
  readonly estOutputTokens: number;
}

interface ActivityShares extends ActivityCounts {
  readonly share: number;
  readonly estTokens: number;
  readonly tokenShare: number;
}

export interface ActivityKindTotals extends ActivityShares {
  readonly kind: ActivityKind;
}

export interface ActivityRow extends ActivityShares {
  readonly key: string;
  readonly kind: ActivityKind;
  readonly namespace: string | null;
  readonly name: string;
  readonly displayName: string;
  readonly errorRate: number;
  readonly avgDurationMs: number | null;
  readonly providers: readonly UsageProvider[];
  readonly machines: readonly string[];
}

export interface ActivitySummary {
  /** False when every contributing machine omitted `activityBuckets` (e.g. an older host). */
  readonly available: boolean;
  readonly totalCalls: number;
  readonly totalErrors: number;
  readonly totalEstInputTokens: number;
  readonly totalEstOutputTokens: number;
  readonly totalEstTokens: number;
  readonly byKind: Readonly<Record<ActivityKind, ActivityKindTotals>>;
  readonly rows: readonly ActivityRow[];
}

const sumCounts = (parts: Parameters<typeof sums<keyof ActivityCounts>>[0]): ActivityCounts =>
  sums(parts, ["calls", "errors", "estInputTokens", "estOutputTokens"]);

function sharesOf(
  { calls, errors, estInputTokens, estOutputTokens }: ActivityCounts,
  whole: ActivityCounts,
): ActivityShares {
  const estTokens = estInputTokens + estOutputTokens;
  return {
    calls,
    errors,
    share: share(calls, whole.calls),
    estInputTokens,
    estOutputTokens,
    estTokens,
    tokenShare: share(estTokens, whole.estInputTokens + whole.estOutputTokens),
  };
}

/** Each row with its shares of all of `rows`. */
function withShares<Row extends ActivityCounts>(rows: readonly Row[]) {
  const whole = sumCounts(rows);
  return rows.map((row) => ({ ...row, ...sharesOf(row, whole) }));
}

function summaryOf(available: boolean, rows: readonly ActivityRow[]): ActivitySummary {
  const whole = sumCounts(rows);
  const totalsOf = (kind: ActivityKind) => ({
    kind,
    ...sharesOf(sumCounts(rows.filter((row) => row.kind === kind)), whole),
  });
  return {
    available,
    totalCalls: whole.calls,
    totalErrors: whole.errors,
    totalEstInputTokens: whole.estInputTokens,
    totalEstOutputTokens: whole.estOutputTokens,
    totalEstTokens: whole.estInputTokens + whole.estOutputTokens,
    byKind: {
      tool: totalsOf("tool"),
      skill: totalsOf("skill"),
      mcp: totalsOf("mcp"),
      subagent: totalsOf("subagent"),
    },
    rows,
  };
}

export const EMPTY_ACTIVITY_SUMMARY = summaryOf(false, []);

export function activityRowKey(
  kind: ActivityKind,
  namespace: string | null | undefined,
  name: string,
): string {
  return `${kind}:${namespace ?? ""}:${name}`;
}

export function activityDisplayName(
  kind: ActivityKind,
  namespace: string | null | undefined,
  name: string,
): string {
  if (!namespace) return name;
  return kind === "mcp" ? `${namespace} / ${name}` : `${namespace}:${name}`;
}

/** Filters activity buckets by visible providers and project filter (machines are already filtered). */
export function filterActivityBuckets(
  buckets: readonly MergedActivityBucket[],
  visible: ReadonlySet<UsageProvider>,
  filter: ScreenFilter,
): MergedActivityBucket[] {
  return buckets.filter(
    (bucket) =>
      visible.has(bucket.provider) && isShown(filter, "projects", bucket.project ?? NONE_KEY),
  );
}

export function summarizeActivity(
  summary: Pick<MergedUsageSummary, "activityBuckets">,
  visible: ReadonlySet<UsageProvider>,
  filter: ScreenFilter,
): ActivitySummary {
  if (summary.activityBuckets === undefined) return EMPTY_ACTIVITY_SUMMARY;
  const used = filterActivityBuckets(summary.activityBuckets, visible, filter).filter(
    ({ calls, errors, estInputTokens = 0, estOutputTokens = 0 }) =>
      calls + errors + estInputTokens + estOutputTokens > 0,
  );
  const byName = groupBy(used, ({ kind, namespace, name }) =>
    activityRowKey(kind, namespace, name),
  );
  const rows = Array.from(byName, ([key, buckets]) => {
    const { kind, namespace = null, name } = buckets[0]!;
    const counts = sumCounts(buckets);
    const providers = new Set(buckets.map(({ provider }) => provider));
    // An older host sends no count, and then every call of a bucket with a duration was timed.
    const timed = buckets.flatMap(
      ({ calls, durationMs, durationCount = durationMs ? calls : 0 }) =>
        durationMs === undefined || durationCount === 0 ? [] : [{ durationMs, durationCount }],
    );
    const { durationMs, durationCount } = sums(timed, ["durationMs", "durationCount"]);
    return {
      key,
      kind,
      namespace,
      name,
      displayName: activityDisplayName(kind, namespace, name),
      ...counts,
      errorRate: share(counts.errors, counts.calls),
      avgDurationMs: durationCount > 0 ? Math.round(durationMs / durationCount) : null,
      providers: PROVIDER_ORDER.filter((provider) => providers.has(provider)),
      machines: [...new Set(buckets.map(({ serverId }) => serverId))].sort(),
    };
  });
  return summaryOf(true, withShares(rows).sort(byCount("calls")));
}

/** Larger first on the chosen count, then on the other one. */
function byCount(sortBy: ActivitySortBy) {
  return (left: ActivityRow, right: ActivityRow): number => {
    const calls = right.calls - left.calls;
    const tokens = right.estTokens - left.estTokens;
    return (
      (sortBy === "tokens" ? tokens || calls : calls || tokens) ||
      right.errors - left.errors ||
      left.displayName.localeCompare(right.displayName)
    );
  };
}

/** Filters rows to a single activity kind, recomputes subset shares, and sorts by the chosen metric. */
export function filterActivityRows(
  rows: readonly ActivityRow[],
  kind: ActivityKindFilter,
  sortBy: ActivitySortBy = "calls",
): readonly ActivityRow[] {
  if (kind === "all") return sortBy === "calls" ? rows : [...rows].sort(byCount(sortBy));
  return withShares(rows.filter((row) => row.kind === kind)).sort(byCount(sortBy));
}

export function formatDurationMs(durationMs: number): string {
  if (durationMs < 1000) return `${Math.round(durationMs)}ms`;
  const seconds = durationMs / 1000;
  if (seconds < 60) return `${seconds.toFixed(seconds >= 10 ? 0 : 1)}s`;
  const rest = Math.round(seconds % 60);
  return `${Math.floor(seconds / 60)}m${rest === 0 ? "" : ` ${rest}s`}`;
}
