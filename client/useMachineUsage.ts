import { type PluginHostSummary, useHosts, useRpc } from "@getpaseo/plugin/client";
import { type UseQueryResult, useQueries, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useRef } from "react";
import { getUsageSummary, type UsageSummary } from "../shared/usage.js";
import {
  mergeMachineSummaries,
  type MachineSummaryContribution,
  type MergedUsageSummary,
} from "./aggregate.js";
import { getPluginRpc } from "./forkSdk.js";
import type { MergedUsage } from "./hosts.js";
import { combineMachines, hostStateFromError, type MachineView } from "./machines.js";
import { earlierWindow, usageWindow, type UsageRange, type UsageWindow } from "./window.js";

/** Reopening Usage shows the last answer at once and refreshes behind it, as T3 does. */
export const KEEP_MS = 30 * 60_000;

// The official app supplies neither export to plugin bundles; the screen then reads its own host only.
export const MULTI_HOST = typeof getPluginRpc === "function" && typeof useHosts === "function";
const NO_HOSTS: readonly PluginHostSummary[] = [];
const useHostList: () => readonly PluginHostSummary[] = MULTI_HOST ? useHosts : () => NO_HOSTS;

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

function askOtherHost(serverId: string, input: UsageWindow["input"]): Promise<UsageSummary> {
  if (!getPluginRpc) throw new Error("This Paseo app cannot read other hosts.");
  return getPluginRpc(serverId)(getUsageSummary, input);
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
  const listed = useHostList();
  return useMemo(
    () =>
      listed.some((entry) => entry.serverId === host.id)
        ? listed
        : [{ serverId: host.id, label: host.label, status: "online" as const }, ...listed],
    [listed, host.id, host.label],
  );
}

function countedSummaries(
  machines: readonly PluginHostSummary[],
  results: readonly UseQueryResult<{ readonly summary: UsageSummary }>[],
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
      },
    });
  }
  return contributions;
}

function machineQuery(machine: PluginHostSummary, result: UseQueryResult<HostAnswer>) {
  return {
    serverId: machine.serverId,
    label: machine.label,
    online: machine.status === "online",
    data: result.data,
    placeholder: result.isPlaceholderData,
    fetching: result.isFetching,
    error: result.error,
  };
}

function mergedHostAnswer(
  machines: readonly PluginHostSummary[],
  results: readonly UseQueryResult<HostAnswer>[],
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
): CurrentUsage {
  const view = combineMachines(
    machines.map((machine, index) => machineQuery(machine, results[index]!)),
    localServerId,
    new Set(hidden),
  );
  return {
    ...view,
    usage: mergedHostAnswer(machines, results, view),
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
  range: UsageRange,
): EarlierUsage {
  const asked = current.live.filter((serverId) => current.fresh.includes(serverId));
  const refresh = () => refreshMachines(machines, results, asked);
  const answered = (serverId: string) =>
    results[machines.findIndex((machine) => machine.serverId === serverId)]?.data !== undefined;
  if (
    range === "all" ||
    !current.usage ||
    current.stale ||
    !current.merged.counted.every(answered)
  ) {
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
  /** Allowed providers; summaries from different access answers must not share cached data. */
  accessKey = "",
): MachineUsage {
  const summarizeHere = useRpc(getUsageSummary);
  const machines = useMachineList(host);
  const client = useQueryClient();
  // `keepPreviousData` cannot do this: `useQueries` gives each new key a new observer with no past.
  const answeredRanges = useRef(new Map<string, UsageRange>());
  const lastAnswer = (serverId: string) => {
    const answered = answeredRanges.current.get(serverId);
    return client.getQueryData<HostAnswer>([
      ...usageSummaryKey(serverId),
      answered,
      timeZone,
      accessKey,
    ]);
  };
  const ask = (serverId: string, input: UsageWindow["input"]) =>
    serverId === host.id ? summarizeHere(input) : askOtherHost(serverId, input);
  const combine = useCallback(
    (results: UseQueryResult<HostAnswer>[]) => combineResults(machines, host.id, hidden, results),
    [machines, host.id, hidden],
  );
  const current = useQueries({
    queries: machines.map((machine) => ({
      queryKey: [...usageSummaryKey(machine.serverId), range, timeZone, accessKey] as const,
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
      combineEarlier(machines, current, results, range),
    [machines, current, range],
  );
  const earlier = useQueries({
    queries: machines.map((machine) => ({
      queryKey: [
        ...usageSummaryKey(machine.serverId),
        "earlier",
        range,
        timeZone,
        accessKey,
      ] as const,
      queryFn: async () => {
        const input = earlierWindow(usageWindow(range, new Date(), timeZone).input);
        return { summary: await ask(machine.serverId, input) };
      },
      // Asked only once the machine's current figures are in, so it never delays them.
      enabled:
        enabled &&
        range !== "all" &&
        machine.status === "online" &&
        current.fresh.includes(machine.serverId),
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
