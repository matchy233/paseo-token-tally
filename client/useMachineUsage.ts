import { type PluginHostSummary, useHosts, useRpc } from "@getpaseo/plugin/client";
import { keepPreviousData, type UseQueryResult, useQueries } from "@tanstack/react-query";
import { useCallback, useMemo } from "react";
import { getUsageSummary, type UsageSummary } from "../shared/usage.js";
import { getPluginRpc } from "./forkSdk.js";
import { combineMachines, hostStateFromError, type MachineView } from "./machines.js";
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

export interface MachineUsage extends MachineView<HostAnswer> {
  readonly refresh: () => void;
}

function askOtherHost(serverId: string, input: UsageWindow["input"]): Promise<UsageSummary> {
  if (!getPluginRpc) throw new Error("This Paseo app cannot read other hosts.");
  return getPluginRpc(serverId)(getUsageSummary, input);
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

function combineResults(
  machines: readonly PluginHostSummary[],
  localServerId: string,
  hidden: ReadonlySet<string>,
  results: readonly UseQueryResult<HostAnswer>[],
): MachineUsage {
  const view = combineMachines(
    machines.map((machine, index) => ({
      serverId: machine.serverId,
      label: machine.label,
      online: machine.status === "online",
      data: results[index]?.data,
      placeholder: results[index]?.isPlaceholderData ?? false,
      fetching: results[index]?.isFetching ?? false,
      error: results[index]?.error ?? null,
    })),
    localServerId,
    hidden,
  );
  return {
    ...view,
    refresh: () => {
      machines.forEach((machine, index) => {
        if (view.live.includes(machine.serverId)) {
          void results[index]?.refetch({ cancelRefetch: false });
        }
      });
    },
  };
}

export function useMachineUsage(
  host: { id: string; label: string },
  range: UsageRange,
  timeZone: string,
  enabled: boolean,
  hidden: ReadonlySet<string>,
): MachineUsage {
  const summarizeHere = useRpc(getUsageSummary);
  const machines = useMachineList(host);
  const combine = useCallback(
    (results: UseQueryResult<HostAnswer>[]) => combineResults(machines, host.id, hidden, results),
    [machines, host.id, hidden],
  );
  return useQueries({
    queries: machines.map((machine) => ({
      queryKey: ["usage-summary", machine.serverId, range, timeZone] as const,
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
