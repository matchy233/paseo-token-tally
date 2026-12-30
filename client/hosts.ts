import type { ProviderSource, UsageSummary } from "../shared/usage.js";
import { mergeMachineSummaries, type MergedUsageSummary, PROVIDER_ORDER } from "./aggregate.js";
import { groupBy, sums } from "./amounts.js";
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
  readonly summary: MergedUsageSummary | null;
  readonly counted: readonly string[];
  readonly skipped: readonly SkippedProvider[];
}

const SOURCE_STATUS_RANK = { ok: 0, missing: 1, failed: 2 } satisfies Record<
  ProviderSource["status"],
  number
>;
const PRICING_STATUS_RANK = { fresh: 0, cached: 1, unavailable: 2 } satisfies Record<
  UsageSummary["pricing"]["status"],
  number
>;

/** The first of the worst. */
const worst = <Status extends string, Entry extends { readonly status: Status }>(
  entries: readonly Entry[],
  rank: Readonly<Record<Status, number>>,
) => entries.reduce((left, right) => (rank[right.status] > rank[left.status] ? right : left));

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

/** How the machines' reads went, as one report; its problems name the machine they come from. */
function combineReports(contributions: readonly HostContribution[]): UsageSummary {
  const summaries = contributions.map(({ summary }) => summary);
  const first = summaries[0]!;
  if (summaries.length === 1) return first;
  const sources = groupBy(
    contributions.flatMap(({ label, summary }) =>
      summary.sources.map((source) => ({
        ...source,
        message: source.message && `${label}: ${source.message}`,
      })),
    ),
    ({ provider }) => provider,
  );
  return {
    ...first,
    pricing: worst(
      summaries.map(({ pricing }) => pricing),
      PRICING_STATUS_RANK,
    ),
    readAt: summaries.reduce((latest, { readAt }) => (readAt > latest ? readAt : latest), ""),
    scanDurationMs: Math.max(...summaries.map(({ scanDurationMs }) => scanDurationMs)),
    sources: PROVIDER_ORDER.flatMap((provider) => {
      const found = sources.get(provider);
      if (!found) return [];
      return [
        {
          provider,
          status: worst(found, SOURCE_STATUS_RANK).status,
          ...sums(found, ["sessions", "scannedFiles"]),
          message: found.flatMap(({ message }) => message || []).join("\n") || null,
        },
      ];
    }),
  };
}

/** Host order sets duplicate precedence. Pass the result of orderHosts for local-first precedence. */
export function mergeHostUsage(
  hosts: readonly HostUsage[],
  selected: ReadonlySet<string>,
): MergedUsage {
  const { contributions, skipped } = withoutCopies(
    hosts.flatMap(({ serverId, label, state, summary }) =>
      selected.has(serverId) && state === "ok" && summary ? [{ serverId, label, summary }] : [],
    ),
  );
  const counted = contributions.filter(
    ({ serverId, summary }) =>
      summary.buckets.length > 0 ||
      summary.sources.length > 0 ||
      !skipped.some((entry) => entry.serverId === serverId),
  );
  return {
    summary: counted.length > 0 ? mergeMachineSummaries(combineReports(counted), counted) : null,
    counted: counted.map(({ serverId }) => serverId),
    skipped,
  };
}
