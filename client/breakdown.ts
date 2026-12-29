import {
  type Amount,
  ALL_PROVIDERS,
  type MergedUsageBucket,
  type MergedUsageSummary,
  metricValue,
  share,
  tokenCount,
  type UsageMetric,
} from "./aggregate.js";
import { NONE_KEY, optionLabel, type ScreenFilter, visibleProviders } from "./screenFilter.js";

export type BreakdownView = "model" | "project" | "activity" | "time";
export type BreakdownSource = Pick<MergedUsageSummary, "buckets" | "projects">;

export interface BreakdownAmount extends Amount {
  readonly costShare: number;
  readonly tokenShare: number;
}

export interface MachineAmount extends Amount {
  readonly serverId: string;
  readonly root: string | null;
}

export interface ProjectRow extends BreakdownAmount {
  readonly key: string;
  readonly name: string;
  readonly agents: number;
  readonly sessions: number | null;
  readonly machines: readonly MachineAmount[];
}

/** Project session counts cover every provider and model, so filtering either makes them untrue. */
export function sessionsKnown(filter: ScreenFilter): boolean {
  return visibleProviders(filter).size === ALL_PROVIDERS.size && filter.models.length === 0;
}

/** Larger first on the metric, then on the other one. */
export function byAmount(metric: UsageMetric): (left: Amount, right: Amount) => number {
  const other: UsageMetric = metric === "cost" ? "tokens" : "cost";
  return (left, right) =>
    metricValue(right, metric) - metricValue(left, metric) ||
    metricValue(right, other) - metricValue(left, other);
}

export function rankRows<Row extends Amount>(rows: readonly Row[], metric: UsageMetric): Row[] {
  return [...rows].sort(byAmount(metric));
}

function groupBy(
  buckets: readonly MergedUsageBucket[],
  key: (bucket: MergedUsageBucket) => string,
): Map<string, MergedUsageBucket[]> {
  const groups = new Map<string, MergedUsageBucket[]>();
  for (const bucket of buckets) {
    if (bucket.costUsd === 0 && tokenCount(bucket.totals) === 0) continue;
    const group = groups.get(key(bucket));
    if (group) group.push(bucket);
    else groups.set(key(bucket), [bucket]);
  }
  return groups;
}

function amountOf(buckets: readonly MergedUsageBucket[]): Amount {
  let costUsd = 0;
  let totalTokens = 0;
  for (const bucket of buckets) {
    costUsd += bucket.costUsd;
    totalTokens += tokenCount(bucket.totals);
  }
  return { costUsd, totalTokens };
}

function sharesOf(amount: Amount, whole: Amount): BreakdownAmount {
  return {
    ...amount,
    costShare: share(amount.costUsd, whole.costUsd),
    tokenShare: share(amount.totalTokens, whole.totalTokens),
  };
}

function machineAmounts(
  buckets: readonly MergedUsageBucket[],
  roots: Readonly<Record<string, string | null>>,
): MachineAmount[] {
  const used = groupBy(buckets, (bucket) => bucket.serverId);
  const serverIds = new Set([...used.keys(), ...Object.keys(roots)]);
  const machines = [...serverIds].map((serverId) => ({
    serverId,
    root: roots[serverId] ?? null,
    ...amountOf(used.get(serverId) ?? []),
  }));
  return rankRows(machines, "cost");
}

export function projectBreakdown(source: BreakdownSource, known: boolean): ProjectRow[] {
  const whole = amountOf(source.buckets);
  return [...groupBy(source.buckets, (bucket) => bucket.project ?? NONE_KEY)].map(
    ([key, group]) => {
      const project = source.projects[key];
      const agents = new Set(group.flatMap((bucket) => (bucket.agent ? [bucket.agent] : [])));
      return {
        key,
        name: optionLabel(source, "projects", key),
        ...sharesOf(amountOf(group), whole),
        agents: agents.size,
        sessions: known ? (project?.sessions ?? null) : null,
        machines: machineAmounts(group, project?.roots ?? {}),
      };
    },
  );
}
