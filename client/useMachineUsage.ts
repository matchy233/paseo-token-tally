import type { PluginHostSummary } from "@getpaseo/plugin/client";
import { type UseQueryResult, useQueries, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useRef } from "react";
import type { UsageSummary } from "../shared/usage.js";
import {
  mergeMachineSummaries,
  type MachineSummaryContribution,
  type MergedUsageSummary,
} from "./aggregate.js";
import type { MergedUsage } from "./hosts.js";
import { combineMachines, hostStateFromError, type MachineView } from "./machines.js";
import { useUsageBackend } from "./usageBackend.js";
import { earlierWindow, usageWindow, type UsageRange, type UsageWindow } from "./window.js";

/** Reopening Usage shows the last answer at once and refreshes behind it, as T3 does. */
export const KEEP_MS = 30 * 60_000;

interface HostAnswer {
  readonly request: UsageWindow;
  readonly summary: UsageSummary;
}

interface MergedHostAnswer extends HostAnswer {
  readonly summary: MergedUsageSummary;
}

interface CurrentUsage extends Omit<MachineView<HostAnswer>, "usage"> {
  readonly usage: MergedHostAnswer | undefined;
  /** Machines whose answer is for the screen's own range, not another range kept on screen. */
  readonly fresh: readonly string[];
  readonly refresh: () => void;
}

interface EarlierUsage {
  readonly summary: MergedUsageSummary | undefined;
  readonly refresh: () => void;
}

export interface MachineUsage extends Omit<CurrentUsage, "fresh"> {
  /** The same length of time just before the window, merged as the window is; absent until every counted machine has answered. */
  readonly earlier: MergedUsageSummary | undefined;
}

/** Prefix of one machine's summary queries; invalidating it reloads that machine's figures. */
export function usageSummaryKey(serverId: string) {
  return ["usage-summary", serverId] as const;
}

const SUMMARY_QUERY = {
  staleTime: 60_000,
  gcTime: KEEP_MS,
  retry: (failures: number, error: Error) =>
    failures < 2 && hostStateFromError(error).state === "failed",
};

export function useMachineList(host: { id: string; label: string }): readonly PluginHostSummary[] {
  const { machines } = useUsageBackend();
  return useMemo(
    () => machines ?? [{ serverId: host.id, label: host.label, status: "online" as const }],
    [machines, host.id, host.label],
  );
}

function countedSummaries(
  machines: readonly PluginHostSummary[],
  results: readonly { readonly data?: { readonly summary: UsageSummary } }[],
  merged: MergedUsage,
): MachineSummaryContribution[] {
  const contributions: MachineSummaryContribution[] = [];
  for (const serverId of merged.counted) {
    const index = machines.findIndex((machine) => machine.serverId === serverId);
    const answer = results[index]?.data;
    if (answer === undefined) continue;
    const skipped = new Set(
      merged.skipped.filter((entry) => entry.serverId === serverId).map((entry) => entry.provider),
    );
    contributions.push({
      serverId,
      summary: {
        ...answer.summary,
        buckets: answer.summary.buckets.filter((entry) => !skipped.has(entry.provider)),
        ...(answer.summary.activityBuckets === undefined
          ? {}
          : {
              activityBuckets: answer.summary.activityBuckets.filter(
                (entry) => !skipped.has(entry.provider),
              ),
            }),
      },
    });
  }
  return contributions;
}

function machineQuery(
  machine: PluginHostSummary,
  result: UseQueryResult<HostAnswer>,
  fallback?: HostAnswer,
) {
  const data = result.data ?? (result.isError ? fallback : undefined);
  const placeholder = result.data !== undefined ? result.isPlaceholderData : data !== undefined;
  return {
    serverId: machine.serverId,
    label: machine.label,
    online: machine.status === "online",
    data,
    placeholder,
    fetching: result.isFetching,
    error: result.error,
  };
}

function mergedHostAnswer(
  machines: readonly PluginHostSummary[],
  results: readonly { readonly data?: HostAnswer }[],
  view: MachineView<HostAnswer>,
): MergedHostAnswer | undefined {
  if (view.usage === undefined) return undefined;
  return {
    ...view.usage,
    summary: mergeMachineSummaries(
      view.usage.summary,
      countedSummaries(machines, results, view.merged),
    ),
  };
}

function refreshMachines(
  machines: readonly PluginHostSummary[],
  results: readonly UseQueryResult<unknown>[],
  live: readonly string[],
): void {
  machines.forEach((machine, index) => {
    if (live.includes(machine.serverId)) {
      void results[index]!.refetch({ cancelRefetch: false });
    }
  });
}

function combineResults(
  machines: readonly PluginHostSummary[],
  localServerId: string,
  hidden: readonly string[],
  results: readonly UseQueryResult<HostAnswer>[],
  fallbacks: readonly (HostAnswer | undefined)[] = [],
): CurrentUsage {
  const queries = machines.map((machine, index) =>
    machineQuery(machine, results[index]!, fallbacks[index]),
  );
  const view = combineMachines(queries, localServerId, new Set(hidden));
  return {
    ...view,
    usage: mergedHostAnswer(machines, queries, view),
    fresh: machines.flatMap((machine, index) => {
      const result = results[index]!;
      return result.data && !result.isPlaceholderData ? [machine.serverId] : [];
    }),
    refresh: () => refreshMachines(machines, results, view.live),
  };
}

function combineEarlier(
  machines: readonly PluginHostSummary[],
  current: CurrentUsage,
  results: readonly UseQueryResult<{ readonly summary: UsageSummary }>[],
): EarlierUsage {
  const asked = current.live.filter((serverId) => current.fresh.includes(serverId));
  const refresh = () => refreshMachines(machines, results, asked);
  const answered = (serverId: string) =>
    results[machines.findIndex((machine) => machine.serverId === serverId)]?.data !== undefined;
  if (!current.usage || current.stale || !current.merged.counted.every(answered)) {
    return { summary: undefined, refresh };
  }
  const contributions = countedSummaries(machines, results, current.merged);
  return { summary: mergeMachineSummaries(current.usage.summary, contributions), refresh };
}

export function useMachineUsage(
  host: { id: string; label: string },
  range: UsageRange,
  timeZone: string,
  enabled: boolean,
  /** The machines the screen filter hides. */
  hidden: readonly string[],
): MachineUsage {
  const { summarize } = useUsageBackend();
  const machines = useMachineList(host);
  const client = useQueryClient();
  // `keepPreviousData` cannot do this: `useQueries` gives each new key a new observer with no past.
  const answeredRanges = useRef(new Map<string, UsageRange>());
  const lastAnswer = (serverId: string) => {
    const answered = answeredRanges.current.get(serverId);
    return client.getQueryData<HostAnswer>([...usageSummaryKey(serverId), answered, timeZone]);
  };
  const ask = (serverId: string, input: UsageWindow["input"]) => summarize(serverId, input);
  const combine = useCallback(
    (results: UseQueryResult<HostAnswer>[]) => {
      // TanStack Query drops `placeholderData` once a failed query leaves `pending`; pass the
      // last answered range as a fallback so stale figures stay visible with the inline error.
      const fallbacks = machines.map((machine) => lastAnswer(machine.serverId));
      return combineResults(machines, host.id, hidden, results, fallbacks);
    },
    [machines, host.id, hidden],
  );
  const current = useQueries({
    queries: machines.map((machine) => ({
      queryKey: [...usageSummaryKey(machine.serverId), range, timeZone] as const,
      queryFn: async (): Promise<HostAnswer> => {
        const request = usageWindow(range, new Date(), timeZone);
        return { request, summary: await ask(machine.serverId, request.input) };
      },
      placeholderData: () => lastAnswer(machine.serverId),
      enabled: enabled && machine.status === "online",
      ...SUMMARY_QUERY,
    })),
    combine,
  });
  useEffect(() => {
    for (const serverId of current.fresh) answeredRanges.current.set(serverId, range);
  }, [current.fresh, range]);
  const combineEarlierResults = useCallback(
    (results: UseQueryResult<{ readonly summary: UsageSummary }>[]) =>
      combineEarlier(machines, current, results),
    [machines, current],
  );
  const earlier = useQueries({
    queries: machines.map((machine) => ({
      queryKey: [...usageSummaryKey(machine.serverId), "earlier", range, timeZone] as const,
      queryFn: async () => {
        const input = earlierWindow(usageWindow(range, new Date(), timeZone).input);
        return { summary: await ask(machine.serverId, input) };
      },
      // Asked only once the machine's current figures are in, so it never delays them.
      enabled: enabled && machine.status === "online" && current.fresh.includes(machine.serverId),
      ...SUMMARY_QUERY,
    })),
    combine: combineEarlierResults,
  });
  return useMemo(() => {
    const { fresh: _fresh, ...usage } = current;
    return {
      ...usage,
      earlier: earlier.summary,
      refresh: () => {
        current.refresh();
        earlier.refresh();
      },
    };
  }, [current, earlier]);
}
