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

export const ACTIVITY_KIND_ORDER: readonly ActivityKind[] = [
  "tool",
  "skill",
  "mcp",
  "subagent",
];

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

export interface ActivityKindTotals {
  readonly kind: ActivityKind;
  readonly calls: number;
  readonly errors: number;
  readonly share: number;
  readonly estInputTokens: number;
  readonly estOutputTokens: number;
  readonly estTokens: number;
  readonly tokenShare: number;
}

export interface ActivityRow {
  readonly key: string;
  readonly kind: ActivityKind;
  readonly namespace: string | null;
  readonly name: string;
  readonly displayName: string;
  readonly calls: number;
  readonly errors: number;
  readonly errorRate: number;
  readonly share: number;
  readonly estInputTokens: number;
  readonly estOutputTokens: number;
  readonly estTokens: number;
  readonly tokenShare: number;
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

function emptyKindTotals(kind: ActivityKind): ActivityKindTotals {
  return {
    kind,
    calls: 0,
    errors: 0,
    share: 0,
    estInputTokens: 0,
    estOutputTokens: 0,
    estTokens: 0,
    tokenShare: 0,
  };
}

export const EMPTY_ACTIVITY_SUMMARY: ActivitySummary = {
  available: false,
  totalCalls: 0,
  totalErrors: 0,
  totalEstInputTokens: 0,
  totalEstOutputTokens: 0,
  totalEstTokens: 0,
  byKind: {
    tool: emptyKindTotals("tool"),
    skill: emptyKindTotals("skill"),
    mcp: emptyKindTotals("mcp"),
    subagent: emptyKindTotals("subagent"),
  },
  rows: [],
};

interface MutableRow {
  readonly key: string;
  readonly kind: ActivityKind;
  readonly namespace: string | null;
  readonly name: string;
  calls: number;
  errors: number;
  estInputTokens: number;
  estOutputTokens: number;
  durationMs: number;
  durationCalls: number;
  readonly providers: Set<UsageProvider>;
  readonly machines: Set<string>;
}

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
  if (kind === "mcp" && namespace) return `${namespace} / ${name}`;
  if (namespace) return `${namespace}:${name}`;
  return name;
}

/** Filters activity buckets by visible providers and project filter (machines are already filtered). */
export function filterActivityBuckets(
  buckets: readonly MergedActivityBucket[],
  visible: ReadonlySet<UsageProvider>,
  filter: ScreenFilter,
): MergedActivityBucket[] {
  return buckets.filter(
    (bucket) =>
      visible.has(bucket.provider) &&
      isShown(filter, "projects", bucket.project ?? NONE_KEY),
  );
}

export function summarizeActivity(
  summary: Pick<MergedUsageSummary, "activityBuckets">,
  visible: ReadonlySet<UsageProvider>,
  filter: ScreenFilter,
): ActivitySummary {
  if (summary.activityBuckets === undefined) return EMPTY_ACTIVITY_SUMMARY;
  const filtered = filterActivityBuckets(summary.activityBuckets, visible, filter);
  const rowsByKey = new Map<string, MutableRow>();
  const kindCalls: Record<ActivityKind, number> = { tool: 0, skill: 0, mcp: 0, subagent: 0 };
  const kindErrors: Record<ActivityKind, number> = { tool: 0, skill: 0, mcp: 0, subagent: 0 };
  const kindEstInput: Record<ActivityKind, number> = { tool: 0, skill: 0, mcp: 0, subagent: 0 };
  const kindEstOutput: Record<ActivityKind, number> = { tool: 0, skill: 0, mcp: 0, subagent: 0 };
  let totalCalls = 0;
  let totalErrors = 0;
  let totalEstInputTokens = 0;
  let totalEstOutputTokens = 0;

  for (const bucket of filtered) {
    const estIn = bucket.estInputTokens ?? 0;
    const estOut = bucket.estOutputTokens ?? 0;
    if (bucket.calls <= 0 && bucket.errors <= 0 && estIn <= 0 && estOut <= 0) continue;
    const namespace = bucket.namespace ?? null;
    const key = activityRowKey(bucket.kind, namespace, bucket.name);
    let row = rowsByKey.get(key);
    if (row === undefined) {
      row = {
        key,
        kind: bucket.kind,
        namespace,
        name: bucket.name,
        calls: 0,
        errors: 0,
        estInputTokens: 0,
        estOutputTokens: 0,
        durationMs: 0,
        durationCalls: 0,
        providers: new Set(),
        machines: new Set(),
      };
      rowsByKey.set(key, row);
    }
    row.calls += bucket.calls;
    row.errors += bucket.errors;
    row.estInputTokens += estIn;
    row.estOutputTokens += estOut;
    if (bucket.durationMs !== undefined) {
      const timedCalls = bucket.durationCount ?? (bucket.durationMs > 0 ? bucket.calls : 0);
      if (timedCalls > 0) {
        row.durationMs += bucket.durationMs;
        row.durationCalls += timedCalls;
      }
    }
    row.providers.add(bucket.provider);
    row.machines.add(bucket.serverId);

    kindCalls[bucket.kind] += bucket.calls;
    kindErrors[bucket.kind] += bucket.errors;
    kindEstInput[bucket.kind] += estIn;
    kindEstOutput[bucket.kind] += estOut;
    totalCalls += bucket.calls;
    totalErrors += bucket.errors;
    totalEstInputTokens += estIn;
    totalEstOutputTokens += estOut;
  }

  const totalEstTokens = totalEstInputTokens + totalEstOutputTokens;

  const rows: ActivityRow[] = [...rowsByKey.values()]
    .map((row): ActivityRow => {
      const displayName = activityDisplayName(row.kind, row.namespace, row.name);
      const estTokens = row.estInputTokens + row.estOutputTokens;
      return {
        key: row.key,
        kind: row.kind,
        namespace: row.namespace,
        name: row.name,
        displayName,
        calls: row.calls,
        errors: row.errors,
        errorRate: row.calls > 0 ? row.errors / row.calls : 0,
        share: share(row.calls, totalCalls),
        estInputTokens: row.estInputTokens,
        estOutputTokens: row.estOutputTokens,
        estTokens,
        tokenShare: share(estTokens, totalEstTokens),
        avgDurationMs: row.durationCalls > 0 ? Math.round(row.durationMs / row.durationCalls) : null,
        providers: PROVIDER_ORDER.filter((provider) => row.providers.has(provider)),
        machines: [...row.machines].sort(),
      };
    })
    .sort(compareActivityRows("calls"));

  const kindTotals = (kind: ActivityKind): ActivityKindTotals => {
    const estInputTokens = kindEstInput[kind];
    const estOutputTokens = kindEstOutput[kind];
    const estTokens = estInputTokens + estOutputTokens;
    return {
      kind,
      calls: kindCalls[kind],
      errors: kindErrors[kind],
      share: share(kindCalls[kind], totalCalls),
      estInputTokens,
      estOutputTokens,
      estTokens,
      tokenShare: share(estTokens, totalEstTokens),
    };
  };

  return {
    available: true,
    totalCalls,
    totalErrors,
    totalEstInputTokens,
    totalEstOutputTokens,
    totalEstTokens,
    byKind: {
      tool: kindTotals("tool"),
      skill: kindTotals("skill"),
      mcp: kindTotals("mcp"),
      subagent: kindTotals("subagent"),
    },
    rows,
  };
}

function compareActivityRows(sortBy: ActivitySortBy) {
  return (left: ActivityRow, right: ActivityRow): number => {
    if (sortBy === "tokens") {
      return (
        right.estTokens - left.estTokens ||
        right.calls - left.calls ||
        right.errors - left.errors ||
        left.displayName.localeCompare(right.displayName)
      );
    }
    return (
      right.calls - left.calls ||
      right.estTokens - left.estTokens ||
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
  if (kind === "all" && sortBy === "calls") return rows;
  const subset = kind === "all" ? rows : rows.filter((row) => row.kind === kind);
  const totalCalls = subset.reduce((sum, row) => sum + row.calls, 0);
  const totalTokens = subset.reduce((sum, row) => sum + row.estTokens, 0);
  return subset
    .map((row) => ({
      ...row,
      share: kind === "all" ? row.share : share(row.calls, totalCalls),
      tokenShare: kind === "all" ? row.tokenShare : share(row.estTokens, totalTokens),
    }))
    .sort(compareActivityRows(sortBy));
}

export function formatDurationMs(durationMs: number): string {
  if (durationMs < 1000) return `${Math.round(durationMs)}ms`;
  const seconds = durationMs / 1000;
  if (seconds < 60) return `${seconds >= 10 ? seconds.toFixed(0) : seconds.toFixed(1)}s`;
  const minutes = Math.floor(seconds / 60);
  const remSeconds = Math.round(seconds % 60);
  return remSeconds === 0 ? `${minutes}m` : `${minutes}m ${remSeconds}s`;
}
