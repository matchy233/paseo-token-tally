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

interface HostAnswer<Summary extends UsageSummary = UsageSummary> {
  readonly request: UsageWindow;
  readonly summary: Summary;
}

export type UsageAnswer = HostAnswer<MergedUsageSummary>;

interface CurrentUsage extends Omit<MachineView<HostAnswer>, "usage"> {
  readonly usage: UsageAnswer | undefined;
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

function combineCurrent(
  machines: readonly PluginHostSummary[],
  localServerId: string,
  hidden: readonly string[],
  results: readonly UseQueryResult<HostAnswer>[],
  lastAnswer: (serverId: string) => HostAnswer | undefined,
): CurrentUsage {
  const asked = machines.map((machine, index) => ({ ...machine, result: results[index]! }));
  const view = combineMachines(
    asked.map(({ serverId, label, status, result }) => {
      // TanStack Query drops `placeholderData` once a failed query leaves `pending`, so the last
      // answered range is given again: its figures stay visible with the inline error.
      const data = result.data ?? (result.isError ? lastAnswer(serverId) : undefined);
      return {
        serverId,
        label,
        online: status === "online",
        data,
        placeholder: result.data === undefined ? data !== undefined : result.isPlaceholderData,
        fetching: result.isFetching,
        error: result.error,
      };
    }),
    localServerId,
    new Set(hidden),
  );
  const { usage, merged, live } = view;
  return {
    ...view,
    usage: usage && {
      ...usage,
      summary: mergeMachineSummaries(usage.summary, merged.contributions),
    },
    fresh: asked.flatMap(({ serverId, result }) =>
      result.data && !result.isPlaceholderData
        ? [{ serverId, answeredAt: result.dataUpdatedAt, fetching: result.isFetching }]
        : [],
    ),
    refresh: () => {
      for (const { serverId, result } of asked) {
        if (live.includes(serverId)) void result.refetch({ cancelRefetch: false });
      }
    },
  };
}

/** Every machine the figures were read from; one whose usage is all copies may have its own earlier. */
function readMachines({ merged }: CurrentUsage): ReadonlySet<string> {
  return new Set([...merged.counted, ...merged.skipped.map(({ serverId }) => serverId)]);
}

function combineEarlier(
  machines: readonly PluginHostSummary[],
  current: CurrentUsage,
  results: readonly UseQueryResult<UsageSummary>[],
) {
  const read = readMachines(current);
  const answers = new Map(machines.map(({ serverId }, index) => [serverId, results[index]?.data]));
  if (current.stale || [...read].some((serverId) => !answers.get(serverId))) return undefined;
  const { summary, contributions } = mergeHostUsage(
    current.hosts.map((host) => ({ ...host, summary: answers.get(host.serverId) })),
    read,
  );
  return summary
    ? {
        summary: mergeMachineSummaries(summary, contributions),
        /** False while a machine still has to be read again: its share may be older than the others'. */
        settled: !current.fresh.some(({ serverId, fetching }) => fetching && read.has(serverId)),
      }
    : undefined;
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
  const current = useQueries({
    queries: machines.map(({ serverId, status }) => ({
      queryKey: answerKey(serverId),
      queryFn: async (): Promise<HostAnswer> => {
        const request = usageWindow(range, new Date(), timeZone);
        return { request, summary: await ask(serverId, request.input) };
      },
      placeholderData: () => lastAnswer(serverId),
      enabled: enabled && status === "online",
      ...SUMMARY_QUERY,
    })),
    combine: useCallback(
      (results: UseQueryResult<HostAnswer>[]) =>
        combineCurrent(machines, host.id, hidden, results, lastAnswer),
      [machines, host.id, hidden],
    ),
  });
  useEffect(() => {
    for (const { serverId } of current.fresh) {
      answeredKeys.current.set(serverId, answerKey(serverId));
    }
  }, [current.fresh, range, timeZone, comparesSessions]);
  const earlierInput =
    current.usage && !current.stale ? earlierWindow(current.usage.request.input) : undefined;
  const earlier = useQueries({
    queries: machines.map(({ serverId, status }) => {
      const answer = current.fresh.find((entry) => entry.serverId === serverId);
      return {
        // The window is in the key so that all machines answer for the same one. It starts at a time
        // of day, not on a bucket edge: cut elsewhere, copies of a session running then would differ
        // and count twice. A refresh can leave the window as it was, so the time of the machine's
        // current answer is there to have its earlier figures read again too.
        queryKey: [
          ...usageSummaryKey(serverId),
          "earlier",
          earlierInput,
          comparesSessions,
          answer?.answeredAt,
        ] as const,
        queryFn: earlierInput ? () => ask(serverId, earlierInput) : skipToken,
        // Asked only once the machine's current figures are in, so it never delays them.
        enabled: enabled && status === "online" && answer !== undefined && !answer.fetching,
        ...SUMMARY_QUERY,
      };
    }),
    combine: useCallback(
      (results: UseQueryResult<UsageSummary>[]) => combineEarlier(machines, current, results),
      [machines, current],
    ),
  });
  // A refresh reads the comparison again, so the last one stays until the new one is in.
  const comparedWith = JSON.stringify([range, timeZone, ...readMachines(current)]);
  const lastEarlier = useRef<{ comparedWith: string; summary: MergedUsageSummary } | null>(null);
  useEffect(() => {
    if (earlier?.settled) lastEarlier.current = { comparedWith, summary: earlier.summary };
  }, [comparedWith, earlier]);
  return useMemo(() => {
    const { fresh: _fresh, ...usage } = current;
    const last = lastEarlier.current;
    const held =
      !earlier?.settled && last?.comparedWith === comparedWith ? last.summary : undefined;
    return { ...usage, earlier: held ?? earlier?.summary };
  }, [current, earlier, comparedWith]);
}
