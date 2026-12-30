import type { ActivityKind } from "../shared/activity.js";
import type { UsageProvider } from "../shared/usage.js";
import {
  type MergedActivityBucket,
  type MergedUsageSummary,
  PROVIDER_ORDER,
  share,
} from "./aggregate.js";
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

function sumCounts(parts: readonly ActivityCounts[]): ActivityCounts {
  const sum = (count: keyof ActivityCounts) =>
    parts.reduce((total, part) => total + part[count], 0);
  return {
    calls: sum("calls"),
    errors: sum("errors"),
    estInputTokens: sum("estInputTokens"),
    estOutputTokens: sum("estOutputTokens"),
  };
}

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
  const found = new Map<
    string,
    { -readonly [Count in keyof ActivityCounts]: number } & {
      readonly named: Pick<ActivityRow, "key" | "kind" | "namespace" | "name">;
      durationMs: number;
      timedCalls: number;
      readonly providers: Set<UsageProvider>;
      readonly machines: Set<string>;
    }
  >();
  for (const bucket of filterActivityBuckets(summary.activityBuckets, visible, filter)) {
    const { kind, name, calls, errors, durationMs, durationCount } = bucket;
    const { namespace = null, estInputTokens = 0, estOutputTokens = 0 } = bucket;
    if (calls + errors + estInputTokens + estOutputTokens === 0) continue;
    const key = activityRowKey(kind, namespace, name);
    let row = found.get(key);
    if (!row) {
      row = {
        named: { key, kind, namespace, name },
        ...sumCounts([]),
        durationMs: 0,
        timedCalls: 0,
        providers: new Set(),
        machines: new Set(),
      };
      found.set(key, row);
    }
    row.calls += calls;
    row.errors += errors;
    row.estInputTokens += estInputTokens;
    row.estOutputTokens += estOutputTokens;
    row.providers.add(bucket.provider);
    row.machines.add(bucket.serverId);
    // An older host sends no count, and then every call of a bucket with a duration was timed.
    const timedCalls = durationCount ?? (durationMs ? calls : 0);
    if (durationMs === undefined || timedCalls === 0) continue;
    row.durationMs += durationMs;
    row.timedCalls += timedCalls;
  }

  const whole = sumCounts([...found.values()]);
  const rows = Array.from(found.values(), ({ named, ...row }): ActivityRow => ({
    ...named,
    displayName: activityDisplayName(named.kind, named.namespace, named.name),
    ...sharesOf(row, whole),
    errorRate: share(row.errors, row.calls),
    avgDurationMs: row.timedCalls > 0 ? Math.round(row.durationMs / row.timedCalls) : null,
    providers: PROVIDER_ORDER.filter((provider) => row.providers.has(provider)),
    machines: [...row.machines].sort(),
  }));
  return summaryOf(true, rows.sort(byCount("calls")));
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
  const subset = rows.filter((row) => row.kind === kind);
  const whole = sumCounts(subset);
  return subset.map((row) => ({ ...row, ...sharesOf(row, whole) })).sort(byCount(sortBy));
}

export function formatDurationMs(durationMs: number): string {
  if (durationMs < 1000) return `${Math.round(durationMs)}ms`;
  const seconds = durationMs / 1000;
  if (seconds < 60) return `${seconds.toFixed(seconds >= 10 ? 0 : 1)}s`;
  const rest = Math.round(seconds % 60);
  return `${Math.floor(seconds / 60)}m${rest === 0 ? "" : ` ${rest}s`}`;
}
