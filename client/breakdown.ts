import type { UsageProvider } from "../shared/usage.js";
import {
  type Amount,
  type MergedUsageBucket,
  type MergedUsageSummary,
  metricValue,
  share,
  tokenCount,
  type UsageMetric,
} from "./aggregate.js";
import { NONE_KEY, optionLabel, type ScreenFilter } from "./screenFilter.js";

export type BreakdownSource = Pick<
  MergedUsageSummary,
  "buckets" | "projects" | "agents" | "outsideSessions"
>;

/** Which session counts still describe what the screen shows. */
export interface SessionsKnown {
  readonly projects: boolean;
  readonly agents: boolean;
  readonly outside: boolean;
}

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

export interface AgentRow extends BreakdownAmount {
  readonly key: string;
  readonly title: string;
  readonly provider: UsageProvider;
  readonly workspace: string | null;
  readonly model: string;
  readonly sessions: number | null;
  /** Where the agent lives; null for usage outside Paseo or an agent the summary no longer lists. */
  readonly target: { readonly serverId: string; readonly agentId: string } | null;
}

/** Counts cover every provider and model, so any provider or model filter makes them untrue. */
export function sessionsKnown(filter: ScreenFilter): SessionsKnown {
  const whole = filter.providers.length === 0 && filter.models.length === 0;
  return {
    projects: whole && filter.agents.length === 0,
    agents: whole,
    outside: whole && filter.projects.length === 0,
  };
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

export function projectBreakdown(source: BreakdownSource, known: SessionsKnown): ProjectRow[] {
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
        sessions: known.projects ? (project?.sessions ?? null) : null,
        machines: machineAmounts(group, project?.roots ?? {}),
      };
    },
  );
}

function mainBucket(group: readonly MergedUsageBucket[]): MergedUsageBucket {
  const models = [...groupBy(group, (bucket) => bucket.model).values()].map((buckets) => ({
    bucket: buckets[0]!,
    ...amountOf(buckets),
  }));
  return rankRows(models, "cost")[0]!.bucket;
}

function agentSessions(source: BreakdownSource, key: string, known: SessionsKnown) {
  if (key === NONE_KEY) return known.outside ? (source.outsideSessions ?? null) : null;
  return known.agents ? (source.agents[key]?.sessions ?? null) : null;
}

export function agentBreakdown(source: BreakdownSource, known: SessionsKnown): AgentRow[] {
  const whole = amountOf(source.buckets);
  return [...groupBy(source.buckets, (bucket) => bucket.agent ?? NONE_KEY)].map(([key, group]) => {
    const agent = source.agents[key];
    const main = mainBucket(group);
    return {
      key,
      title: optionLabel(source, "agents", key),
      provider: main.provider,
      workspace: agent?.workspace ?? null,
      model: main.model,
      ...sharesOf(amountOf(group), whole),
      sessions: agentSessions(source, key, known),
      target: agent ? { serverId: agent.serverId, agentId: agent.id } : null,
    };
  });
}
