import {
  ALL_PROVIDERS,
  type MergedUsageBucket,
  type MergedUsageSummary,
  tokenCount,
} from "./aggregate.js";
import {
  type Amount,
  amountOf,
  type BreakdownAmount,
  groupBy,
  rankRows,
  sharesOf,
} from "./amounts.js";
import { NONE_KEY, optionLabel, type ScreenFilter, visibleProviders } from "./screenFilter.js";

export type BreakdownView = "model" | "project" | "activity" | "time";
export type BreakdownSource = Pick<MergedUsageSummary, "buckets" | "projects">;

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

function machineAmounts(
  buckets: readonly MergedUsageBucket[],
  roots: Readonly<Record<string, string | null>>,
): MachineAmount[] {
  const used = groupBy(buckets, ({ serverId }) => serverId);
  const serverIds = new Set([...used.keys(), ...Object.keys(roots)]);
  const machines = Array.from(serverIds, (serverId) => ({
    serverId,
    root: roots[serverId] ?? null,
    ...amountOf(used.get(serverId) ?? []),
  }));
  return rankRows(machines, "cost");
}

export function projectBreakdown(source: BreakdownSource, known: boolean): ProjectRow[] {
  const whole = amountOf(source.buckets);
  const used = source.buckets.filter(
    ({ costUsd, totals }) => costUsd !== 0 || tokenCount(totals) !== 0,
  );
  const byProject = groupBy(used, ({ project }) => project ?? NONE_KEY);
  return Array.from(byProject, ([key, buckets]) => {
    const project = source.projects[key];
    return {
      key,
      name: optionLabel(source, "projects", key),
      ...sharesOf(amountOf(buckets), whole),
      agents: new Set(buckets.flatMap(({ agent }) => agent || [])).size,
      sessions: known ? (project?.sessions ?? null) : null,
      machines: machineAmounts(buckets, project?.roots ?? {}),
    };
  });
}
