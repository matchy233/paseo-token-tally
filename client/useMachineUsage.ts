import { type PluginHostSummary, useHosts, useRpc } from "@getpaseo/plugin/client";
import { keepPreviousData, type UseQueryResult, useQueries } from "@tanstack/react-query";
import { useCallback, useMemo } from "react";
import { getUsageSummary, type UsageSummary } from "../shared/usage.js";
import {
  mergeMachineSummaries,
  type MachineSummaryContribution,
  type MergedUsageSummary,
} from "./aggregate.js";
import { getPluginRpc } from "./forkSdk.js";
import { combineMachines, hostStateFromError, type MachineView } from "./machines.js";
import { hiddenMachines } from "./screenFilter.js";
import { usageWindow, type UsageRange, type UsageWindow } from "./window.js";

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

export interface MachineUsage extends Omit<MachineView<HostAnswer>, "usage"> {
  readonly usage: MergedHostAnswer | undefined;
  readonly refresh: () => void;
}

function askOtherHost(serverId: string, input: UsageWindow["input"]): Promise<UsageSummary> {
  if (!getPluginRpc) throw new Error("This Paseo app cannot read other hosts.");
  return getPluginRpc(serverId)(getUsageSummary, input);
}

/** Prefix of one machine's summary queries; invalidating it reloads that machine's figures. */
export function usageSummaryKey(serverId: string) {
  return ["usage-summary", serverId] as const;
}

function useMachineList(host: { id: string; label: string }): readonly PluginHostSummary[] {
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
  results: readonly UseQueryResult<HostAnswer>[],
  view: MachineView<HostAnswer>,
): MachineSummaryContribution[] {
  const contributions: MachineSummaryContribution[] = [];
  for (const serverId of view.merged.counted) {
    const index = machines.findIndex((machine) => machine.serverId === serverId);
    const answer = results[index]?.data;
    if (answer === undefined) continue;
    const skipped = new Set(
      view.merged.skipped
        .filter((entry) => entry.serverId === serverId)
        .map((entry) => entry.provider),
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
      countedSummaries(machines, results, view),
    ),
  };
}

function refreshMachines(
  machines: readonly PluginHostSummary[],
  results: readonly UseQueryResult<HostAnswer>[],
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
  kept: readonly string[],
  results: readonly UseQueryResult<HostAnswer>[],
): MachineUsage {
  const view = combineMachines(
    machines.map((machine, index) => machineQuery(machine, results[index]!)),
    localServerId,
    hiddenMachines(kept, machines.map((machine) => machine.serverId)),
  );
  return {
    ...view,
    usage: mergedHostAnswer(machines, results, view),
    refresh: () => refreshMachines(machines, results, view.live),
  };
}

export function useMachineUsage(
  host: { id: string; label: string },
  range: UsageRange,
  timeZone: string,
  enabled: boolean,
  /** The machines the screen filter keeps; empty keeps every machine. */
  kept: readonly string[],
): MachineUsage {
  const summarizeHere = useRpc(getUsageSummary);
  const machines = useMachineList(host);
  const combine = useCallback(
    (results: UseQueryResult<HostAnswer>[]) => combineResults(machines, host.id, kept, results),
    [machines, host.id, kept],
  );
  return useQueries({
    queries: machines.map((machine) => ({
      queryKey: [...usageSummaryKey(machine.serverId), range, timeZone] as const,
      queryFn: async (): Promise<HostAnswer> => {
        const request = usageWindow(range, new Date(), timeZone);
        const summary =
          machine.serverId === host.id
            ? await summarizeHere(request.input)
            : await askOtherHost(machine.serverId, request.input);
        return { request, summary };
      },
      placeholderData: keepPreviousData,
      staleTime: 60_000,
      gcTime: KEEP_MS,
      enabled: enabled && machine.status === "online",
      retry: (failures: number, error: Error) =>
        failures < 2 && hostStateFromError(error).state === "failed",
    })),
    combine,
  });
}
