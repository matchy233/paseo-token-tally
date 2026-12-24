import type { PluginHostSummary } from "@getpaseo/plugin/client";
import {
  type QueryKey,
  skipToken,
  type UseQueryResult,
  useQueries,
  useQueryClient,
} from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useRef } from "react";
import type { UsageSummary } from "../shared/usage.js";
import { mergeMachineSummaries, type MergedUsageSummary } from "./aggregate.js";
import { mergeHostUsage } from "./hosts.js";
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
  readonly fresh: readonly {
    readonly serverId: string;
    readonly answeredAt: number;
    readonly fetching: boolean;
  }[];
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

function mergedHostAnswer({
  usage,
  merged,
}: MachineView<HostAnswer>): MergedHostAnswer | undefined {
  if (usage === undefined) return undefined;
  return { ...usage, summary: mergeMachineSummaries(usage.summary, merged.contributions) };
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
    usage: mergedHostAnswer(view),
    fresh: machines.flatMap((machine, index) => {
      const { data, isPlaceholderData, dataUpdatedAt, isFetching } = results[index]!;
      return data && !isPlaceholderData
        ? [{ serverId: machine.serverId, answeredAt: dataUpdatedAt, fetching: isFetching }]
        : [];
    }),
    refresh: () => refreshMachines(machines, results, view.live),
  };
}

/** Every machine the figures were read from; one whose usage is all copies may have its own earlier. */
function readMachines({ merged }: CurrentUsage): ReadonlySet<string> {
  return new Set([...merged.counted, ...merged.skipped.map(({ serverId }) => serverId)]);
}

interface EarlierUsage {
  readonly summary: MergedUsageSummary;
  /** False while a machine still has to be read again: its share may be older than the others'. */
  readonly settled: boolean;
}

function combineEarlier(
  machines: readonly PluginHostSummary[],
  current: CurrentUsage,
  results: readonly UseQueryResult<{ readonly summary: UsageSummary }>[],
): EarlierUsage | undefined {
  const read = readMachines(current);
  const hosts = current.hosts.map((host) => ({
    ...host,
    summary: results[machines.findIndex(({ serverId }) => serverId === host.serverId)]?.data
      ?.summary,
  }));
  const complete = hosts.every(({ serverId, summary }) => !read.has(serverId) || summary);
  if (current.stale || !complete) return undefined;
  const { summary, contributions } = mergeHostUsage(hosts, read);
  if (summary === null) return undefined;
  return {
    summary: mergeMachineSummaries(summary, contributions),
    settled: !current.fresh.some(({ serverId, fetching }) => fetching && read.has(serverId)),
  };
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
  const answeredKeys = useRef(new Map<string, QueryKey>());
  const lastAnswer = (serverId: string) => {
    const answered = answeredKeys.current.get(serverId);
    return answered && client.getQueryData<HostAnswer>(answered);
  };
  // Session detail is only for telling copies apart, and a lone machine has nothing to compare.
  const comparesSessions = machines.length > 1;
  const ask = (serverId: string, input: UsageWindow["input"]) =>
    summarize(serverId, comparesSessions ? { ...input, sessionPresence: true } : input);
  const answerKey = (serverId: string) =>
    [...usageSummaryKey(serverId), range, timeZone, comparesSessions] as const;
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
      queryKey: answerKey(machine.serverId),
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
    for (const { serverId } of current.fresh) {
      answeredKeys.current.set(serverId, answerKey(serverId));
    }
  }, [current.fresh, range, timeZone, comparesSessions]);
  const combineEarlierResults = useCallback(
    (results: UseQueryResult<{ readonly summary: UsageSummary }>[]) =>
      combineEarlier(machines, current, results),
    [machines, current],
  );
  const earlierInput =
    current.usage && !current.stale ? earlierWindow(current.usage.request.input) : undefined;
  const answeredEarlier = useQueries({
    queries: machines.map((machine) => {
      const answer = current.fresh.find(({ serverId }) => serverId === machine.serverId);
      return {
        // The window is in the key so that all machines answer for the same one. It starts at a time
        // of day, not on a bucket edge: cut elsewhere, copies of a session running then would differ
        // and count twice. A refresh can leave the window as it was, so the time of the machine's
        // current answer is there to have its earlier figures read again too.
        queryKey: [
          ...usageSummaryKey(machine.serverId),
          "earlier",
          earlierInput,
          comparesSessions,
          answer?.answeredAt,
        ] as const,
        queryFn: earlierInput
          ? async () => ({ summary: await ask(machine.serverId, earlierInput) })
          : skipToken,
        // Asked only once the machine's current figures are in, so it never delays them.
        enabled:
          enabled && machine.status === "online" && answer !== undefined && !answer.fetching,
        ...SUMMARY_QUERY,
      };
    }),
    combine: combineEarlierResults,
  });
  // A refresh reads the comparison again, so the last one stays until the new one is in.
  const comparedWith = JSON.stringify([range, timeZone, ...readMachines(current)]);
  const lastEarlier = useRef<{ comparedWith: string; summary: MergedUsageSummary } | null>(null);
  useEffect(() => {
    if (answeredEarlier?.settled) {
      lastEarlier.current = { comparedWith, summary: answeredEarlier.summary };
    }
  }, [comparedWith, answeredEarlier]);
  return useMemo(() => {
    const { fresh: _fresh, ...usage } = current;
    const last = lastEarlier.current;
    const held = last?.comparedWith === comparedWith ? last.summary : undefined;
    const answered = answeredEarlier?.summary;
    return { ...usage, earlier: answeredEarlier?.settled ? answered : (held ?? answered) };
  }, [current, answeredEarlier, comparedWith]);
}
