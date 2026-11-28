import { getPluginRpc, type PluginHostSummary, useHosts, useRpc } from "@getpaseo/plugin/client";
import { keepPreviousData, type UseQueryResult, useQueries } from "@tanstack/react-query";
import { useCallback, useMemo } from "react";
import { getUsageSummary, type UsageSummary } from "../shared/usage.js";
import { type HostUsage, type MergedUsage, mergeHostUsage, orderHosts } from "./hosts.js";
import { hostStateFromError, hostUsage } from "./machines.js";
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

export interface MachineUsage {
  /** Every machine in display order: this host first, then by label. */
  readonly hosts: readonly HostUsage[];
  readonly merged: MergedUsage;
  readonly usage: HostAnswer | undefined;
  /** A counted machine still shows another range's answer. */
  readonly stale: boolean;
  readonly refreshing: boolean;
  readonly error: Error | null;
  readonly refresh: () => void;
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

function combineMachines(
  machines: readonly PluginHostSummary[],
  localServerId: string,
  hidden: ReadonlySet<string>,
  results: readonly UseQueryResult<HostAnswer>[],
): MachineUsage {
  const answers = new Map<string, UseQueryResult<HostAnswer>>();
  const online = new Set<string>();
  const rows = machines.map((machine, index) => {
    const result = results[index];
    if (result) answers.set(machine.serverId, result);
    if (machine.status === "online") online.add(machine.serverId);
    return hostUsage({
      serverId: machine.serverId,
      label: machine.label,
      online: machine.status === "online",
      summary: result?.data?.summary,
      placeholder: result?.isPlaceholderData ?? false,
      error: result?.error ?? null,
    });
  });
  const hosts = orderHosts(rows, localServerId);
  const shown = hosts.filter((entry) => !hidden.has(entry.serverId));
  const live = shown.flatMap((entry) => {
    const result = answers.get(entry.serverId);
    return result && online.has(entry.serverId) ? [result] : [];
  });
  const merged = mergeHostUsage(hosts, new Set(shown.map((entry) => entry.serverId)));
  const [first] = merged.counted;
  const request = first ? answers.get(first)?.data?.request : undefined;
  const waiting = shown.some((entry) => entry.state === "loading");
  const failure = shown.find((entry) => entry.message)?.message;
  return {
    hosts,
    merged,
    usage: merged.summary && request ? { request, summary: merged.summary } : undefined,
    stale: merged.counted.some((id) => answers.get(id)?.isPlaceholderData),
    refreshing: live.some((result) => result.isFetching),
    error: merged.summary || waiting ? null : new Error(failure ?? "No machine could be read."),
    refresh: () => {
      for (const result of live) void result.refetch({ cancelRefetch: false });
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
    (results: UseQueryResult<HostAnswer>[]) => combineMachines(machines, host.id, hidden, results),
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
            : await getPluginRpc(machine.serverId)(getUsageSummary, request.input);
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
