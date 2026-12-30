import {
  type QueryClient,
  skipToken,
  useMutation,
  useQueries,
  useQuery,
  useQueryClient,
  type UseQueryResult,
} from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { QuotaHistoryOutput } from "../shared/quotaHistory.js";
import { knownProvider } from "./aggregate.js";
import {
  antigravityTarget,
  updateAntigravityLogins,
  withAntigravityLogins,
} from "./antigravityLogins.js";
import { type LimitsReading, readUsageReports, USAGE_REPORTS_KEY } from "./limitsReader.js";
import { providerUsageToQuotaSnapshots } from "./quotaSnapshots.js";
import { useUsageBackend } from "./usageBackend.js";
import { KEEP_MS } from "./useMachineUsage.js";
import type { QuotaHistoryDays } from "./windowHistory.js";

const QUERY = { staleTime: 60_000, gcTime: KEEP_MS };
const HISTORY_KEY = ["quota-history"];
/** The widest first: while the daemon still reads old logs, one range polls for all of them. */
const HISTORY_DAYS: readonly QuotaHistoryDays[] = [30, 7];
const POLL_MS = 350;

const combineHistory = (results: UseQueryResult<QuotaHistoryOutput>[]) => {
  const of = (days: QuotaHistoryDays) => {
    const { data, isLoading, error } = results[HISTORY_DAYS.indexOf(days)]!;
    return { data, loading: isLoading, error };
  };
  return {
    byDays: { 7: of(7), 30: of(30) },
    fetching: results.some(({ isFetching }) => isFetching),
  };
};

function useQuotaHistory(enabled: boolean) {
  const { readQuotaHistory } = useUsageBackend();
  const client = useQueryClient();
  const [requested, setRequested] = useState<readonly QuotaHistoryDays[]>([]);
  const [polled, setPolled] = useState<QuotaHistoryDays | null>(null);
  const [outdated, setOutdated] = useState(false);
  const query = (days: QuotaHistoryDays) => ({
    queryKey: [...HISTORY_KEY, days],
    queryFn: () => readQuotaHistory({ days }),
    ...QUERY,
  });
  const { byDays, fetching } = useQueries({
    queries: HISTORY_DAYS.map((days) => ({
      ...query(days),
      enabled: enabled && requested.includes(days),
      refetchInterval: ({ state }: { state: { data?: QuotaHistoryOutput; error: unknown } }) =>
        days === polled && !state.error && state.data?.passiveScanPending ? POLL_MS : false,
      retry: false,
    })),
    combine: combineHistory,
  });

  const pending = HISTORY_DAYS.filter(
    (days) =>
      enabled &&
      requested.includes(days) &&
      byDays[days].data?.passiveScanPending &&
      !byDays[days].error,
  );
  useEffect(() => {
    if (polled !== null && !pending.includes(polled)) {
      for (const days of pending) {
        void client.invalidateQueries({ queryKey: [...HISTORY_KEY, days], exact: true });
      }
    }
    setPolled(pending[0] ?? null);
  }, [pending.join()]);

  // TanStack Query joins a refresh to a first read that is still running, which may have missed
  // what was just stored. So a refresh waits until nothing is being read.
  useEffect(() => {
    if (!outdated || fetching) return;
    setOutdated(false);
    void client.invalidateQueries({ queryKey: HISTORY_KEY });
  }, [outdated, fetching, client]);

  const request = useCallback(
    (days: QuotaHistoryDays) =>
      setRequested((current) => (current.includes(days) ? current : [...current, days])),
    [],
  );
  const prefetch = useCallback(
    (days: QuotaHistoryDays) => {
      if (enabled) void client.prefetchQuery(query(days));
    },
    [enabled, client, readQuotaHistory],
  );
  return {
    fetching,
    opened: requested.length > 0,
    refresh: useCallback(() => setOutdated(true), []),
    history: useMemo(() => ({ byDays, request, prefetch }), [byDays, request, prefetch]),
  };
}

/**
 * Stores what the limits show in the quota history, once per reading, and says when it changed. One
 * that could not be stored is tried again with the next read, and when the first history is opened.
 */
function useRecordedLimits(
  settled: boolean,
  providers: ReturnType<typeof withAntigravityLogins>,
  historyOpened: boolean,
  onRecorded: () => void,
) {
  const { recordQuotaSnapshots } = useUsageBackend();
  const recorded = useRef("");
  useEffect(() => {
    if (!settled) return;
    const snapshots = providerUsageToQuotaSnapshots(providers);
    const reading = snapshots
      .map(({ provider, accountKey, windowId, capturedAtMs, remainingPct }) =>
        [provider, accountKey, windowId, Math.round(capturedAtMs / 1000), remainingPct].join(":"),
      )
      .join("|");
    if (snapshots.length === 0 || reading === recorded.current) return;
    recorded.current = reading;
    recordQuotaSnapshots({ snapshots }).then(
      (result) => {
        if (!result || result.recorded > 0 || result.resetsDetected > 0) onRecorded();
      },
      () => {
        if (recorded.current === reading) recorded.current = "";
      },
    );
  }, [settled, providers, historyOpened, recordQuotaSnapshots, onRecorded]);
}

type AntigravityLogins = Awaited<
  ReturnType<ReturnType<typeof useUsageBackend>["listAntigravityLogins"]>
>;
const CREDITS_KEY = ["reset-credits"];
export const CLAUDE_KEY = ["claude-logins"];
export const ANTIGRAVITY_KEY = ["antigravity-logins"];

/** Reads everything again after a change of the settings that say which sources there are. */
export function rereadLimitSources(client: QueryClient) {
  for (const queryKey of [USAGE_REPORTS_KEY, CREDITS_KEY, CLAUDE_KEY, HISTORY_KEY]) {
    void client.invalidateQueries({ queryKey });
  }
  // Read only on a manual refresh, so invalidating would leave cards a toggle turned off.
  void client.resetQueries({ queryKey: ANTIGRAVITY_KEY });
}

export type LimitsData = ReturnType<typeof useLimitsData>;

/** Everything the Limits tab shows, read from the screen's host once the tab is open. */
export function useLimitsData(onLimits: boolean) {
  const { readLimits, listResetCredits, listClaudeLogins, listAntigravityLogins } =
    useUsageBackend();
  const client = useQueryClient();
  const enabled = onLimits && readLimits !== undefined;
  const quotaHistory = useQuotaHistory(enabled);
  const { history, refresh: refreshHistory } = quotaHistory;
  // An automatic read: the host answers from its cache and leaves manual sources alone.
  const limits = useQuery({
    queryKey: USAGE_REPORTS_KEY,
    queryFn: readLimits ? () => readUsageReports(client, readLimits) : skipToken,
    enabled,
    ...QUERY,
  });
  const refreshLimits = useMutation({
    mutationFn: async (reportId: string | undefined) =>
      readLimits &&
      readUsageReports(client, readLimits, {
        forceRefresh: true,
        ...(reportId !== undefined && { reportIds: [reportId] }),
      }),
    onSuccess: (reading) => client.setQueryData(USAGE_REPORTS_KEY, reading),
  });
  // Banked resets come from this plugin's daemon; the limits show without them while they load.
  const credits = useQuery({
    queryKey: CREDITS_KEY,
    queryFn: () => listResetCredits({}),
    enabled,
    ...QUERY,
  });
  // Accounts Paseo does not read. A host on an older plugin has no such RPC and shows none.
  const logins = useQuery({
    queryKey: CLAUDE_KEY,
    queryFn: () => listClaudeLogins({}),
    enabled,
    retry: false,
    ...QUERY,
  });
  // Reading these runs `agy`, which Google asks to do only when the user does, so only a refresh.
  const antigravity = useQuery<AntigravityLogins>({
    queryKey: ANTIGRAVITY_KEY,
    queryFn: skipToken,
    gcTime: KEEP_MS,
  });
  const refreshAntigravity = useMutation({
    mutationFn: (email: string | null | undefined) =>
      listAntigravityLogins(email === undefined ? {} : { email }),
    onSuccess: (fresh, email) => {
      client.setQueryData<AntigravityLogins>(ANTIGRAVITY_KEY, (previous) => ({
        accounts: updateAntigravityLogins(previous?.accounts ?? [], fresh.accounts, email),
      }));
    },
  });

  // A manual refresh publishes no `usage_report_changed`, so this is what records it, on whichever
  // tab it settles. Extra Antigravity logins are awaited so a bare report joins the default
  // account's series.
  const busy = refreshLimits.isPending || refreshAntigravity.isPending;
  const providers = useMemo(
    () => withAntigravityLogins(limits.data?.providers ?? [], antigravity.data?.accounts ?? []),
    [limits.data, antigravity.data],
  );
  useRecordedLimits(!limits.isFetching && !busy, providers, quotaHistory.opened, refreshHistory);

  // The daemon stores what it reads for these three in the same history. Waiting for all of them
  // makes one refresh read the history once.
  const readingAccounts = credits.isFetching || logins.isFetching || refreshAntigravity.isPending;
  const readAt = [credits, logins, antigravity].map((read) => read.dataUpdatedAt).join();
  const seen = useRef("0,0,0");
  useEffect(() => {
    if (!onLimits || readingAccounts || readAt === seen.current) return;
    seen.current = readAt;
    refreshHistory();
  }, [onLimits, readingAccounts, readAt, refreshHistory]);

  const { mutate: readAgain, variables: pendingReport } = refreshLimits;
  const { mutate: readAntigravity } = refreshAntigravity;
  const actions = useMemo(() => {
    const shown = () => client.getQueryData<LimitsReading>(USAGE_REPORTS_KEY)?.providers ?? [];
    const refreshAccount = (reportId: string) => {
      if (!readLimits) return;
      readAgain(reportId);
      const target = antigravityTarget(shown(), reportId);
      if (target !== undefined) readAntigravity(target);
    };
    return {
      refreshAccount,
      refresh: () => {
        if (!readLimits) return;
        readAgain(undefined);
        void credits.refetch();
        void logins.refetch();
        readAntigravity(undefined);
      },
      redeemed: (reportId?: string) => {
        void credits.refetch();
        const report = shown().find((usage) => usage.reportId === reportId);
        if (!report || knownProvider(report.providerId) === "claude") void logins.refetch();
        if (reportId !== undefined) refreshAccount(reportId);
      },
    };
  }, [client, readLimits, readAgain, readAntigravity, credits.refetch, logins.refetch]);

  return {
    unavailable: readLimits === undefined,
    reading: limits.data,
    credits: credits.data,
    logins: logins.data?.accounts,
    antigravityLogins: antigravity.data?.accounts,
    history,
    accountRefresh: useMemo(
      () => ({
        pending: (busy && pendingReport) || null,
        busy,
        run: actions.refreshAccount,
      }),
      [busy, pendingReport, actions],
    ),
    redeemed: actions.redeemed,
    refresh: actions.refresh,
    refreshing:
      limits.isFetching || refreshLimits.isPending || readingAccounts || quotaHistory.fetching,
    error: limits.error ?? refreshLimits.error,
  };
}
