// Ported from T3 Code (MIT, Copyright (c) 2026 T3 Tools Inc.):
// apps/web/src/components/usage/UsagePage.tsx (header, filters and page layout).
import type { PluginTheme } from "@getpaseo/plugin";
import type { PluginScreenProps } from "@getpaseo/plugin/client";
import { Icon, Modal, ScrollView } from "@getpaseo/plugin/client/ui";
import {
  skipToken,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  Platform,
  Pressable,
  type ScrollView as NativeScrollView,
  Text,
  View,
  type ViewStyle,
} from "react-native";
import type { QuotaProvider } from "../shared/contracts/quota.js";
import type { UsageProvider } from "../shared/usage.js";
import {
  knownProvider,
  type MergedUsageSummary,
  PROVIDER_LABELS,
  PROVIDER_ORDER,
  QUOTA_PROVIDER_ORDER,
  type UsageMetric,
  usageNotices,
} from "./aggregate.js";
import {
  antigravityTarget,
  updateAntigravityLogins,
  withAntigravityLogins,
} from "./antigravityLogins.js";
import { DimensionMenu, FilterBar, offersModels } from "./FilterBar.js";
import { HISTORY_INFO, HistorySettingsCard } from "./HistorySettings.js";
import { comparison, earlierSpan, missingUsageNote, retentionNote } from "./comparison.js";
import type { DaypartBoundaries } from "./dayparts.js";
import { modelUsage, projectAgents, projectUsage, screenFigures } from "./figures.js";
import {
  type LimitsReader,
  type LimitsRequest,
  readUsageReports,
  USAGE_REPORTS_KEY,
} from "./limitsReader.js";
import { LimitsView, type QuotaHistoryByDays } from "./LimitsView.js";
import type { HostUsage } from "./hosts.js";
import { OverlayHost } from "./Dialog.js";
import { MachineFilter } from "./MachineFilter.js";
import { machineNotice } from "./machines.js";
import { overrideNotices, priceTargets } from "./priceEditor.js";
import type { PageSize } from "./pagination.js";
import { PriceEditor } from "./PriceEditorModal.js";
import { ProviderMark } from "./providers.js";
import { providerUsageToQuotaSnapshots } from "./quotaSnapshots.js";
import { RedactionProvider } from "./RedactedText.js";
import { DELAY_MS, GAP, ICON, RADIUS, roles, space, TEXT, WEIGHT } from "./scale.js";
import {
  allShown,
  type FilterDimension,
  filterLabel,
  isShown,
  type ScreenFilter,
  showAll,
  showValue,
  valueLabel,
  visibleProviders,
  visibleQuotaProviders,
} from "./screenFilter.js";
import type { UsageTab } from "./shortcuts.js";
import {
  type HeaderMode,
  headerIsStacked,
  modelFilterInBreadcrumb,
  PAGE_MAX_WIDTH,
  type PageDensity,
  pageDensity,
  pageIsCompact,
  resolveHeaderMode,
} from "./responsive.js";
import { FilterMenu, Segmented, SelectMenu, textStyles, useMeasuredWidth } from "./ui.js";
import { UsageBackendContext, useUsageBackend } from "./usageBackend.js";
import { UsageOverview } from "./UsageOverview.js";
import { UsageRangeControl } from "./UsageRangeControl.js";
import { KEEP_MS, useMachineUsage } from "./useMachineUsage.js";
import type { BreakdownView, ChartStyle, LimitDisplayMode } from "./usagePreferences.js";
import { useUsagePreferences } from "./useUsagePreferences.js";
import { useRetentionShortfall } from "./useRetentionShortfall.js";
import { useUsageShortcuts } from "./useUsageShortcuts.js";
import {
  type DayRange,
  localTimeZone,
  rangeKey,
  type UsageRange,
} from "./window.js";
import type { QuotaHistoryDays } from "./windowHistory.js";

type FilterChange = (next: ScreenFilter) => void;

const TAB_OPTIONS = [
  { value: "cost", label: "Cost" },
  { value: "tokens", label: "Tokens" },
  { value: "limits", label: "Limits" },
] as const;

const RANGE_SLOT_MIN_WIDTH_WIDE = 320;

function useDelayedFlag(active: boolean, delayMs: number): boolean {
  const [shown, setShown] = useState(false);
  useEffect(() => {
    if (!active) {
      setShown(false);
      return;
    }
    const timer = setTimeout(() => setShown(true), delayMs);
    return () => clearTimeout(timer);
  }, [active, delayMs]);
  return shown;
}

function ProviderFilter({
  theme,
  filter,
  onChange,
  onLimits,
}: {
  readonly theme: PluginTheme;
  readonly filter: ScreenFilter;
  readonly onChange: FilterChange;
  readonly onLimits: boolean;
}) {
  const providers = onLimits ? QUOTA_PROVIDER_ORDER : PROVIDER_ORDER;
  const all = allShown(filter, "providers", providers);
  const labelOf = (_: string, provider: string) => PROVIDER_LABELS[provider as QuotaProvider];
  return (
    <FilterMenu
      theme={theme}
      label={filterLabel("providers", providers, filter.providers, labelOf)}
      accessibilityLabel="Filter providers"
      all={{
        label: "All providers",
        checked: all,
        onPress: () => onChange(showAll(filter, "providers", providers, !all)),
      }}
      options={providers.map((provider) => {
        const shown = isShown(filter, "providers", provider);
        return {
          key: provider,
          label: PROVIDER_LABELS[provider],
          checked: shown,
          onPress: () => onChange(showValue(filter, "providers", provider, !shown)),
          leading: <ProviderMark provider={provider} size={ICON["3.5"]} theme={theme} />,
        };
      })}
    />
  );
}

function LoadingBlock({ theme }: { readonly theme: PluginTheme }) {
  return (
    <View style={{ minHeight: 320, alignItems: "center", justifyContent: "center", gap: GAP.related }}>
      <ActivityIndicator color={roles(theme).muted} />
      <Text accessibilityLiveRegion="polite" style={textStyles(theme).muted}>
        Loading usage…
      </Text>
    </View>
  );
}

function EmptyStateBlock({ theme, message }: { readonly theme: PluginTheme; readonly message: string }) {
  return (
    <View style={{ minHeight: 320, alignItems: "center", justifyContent: "center", padding: space(4) }}>
      <Text style={textStyles(theme).muted}>{message}</Text>
    </View>
  );
}

function InlineErrorBanner({ theme, message }: { readonly theme: PluginTheme; readonly message: string }) {
  const role = roles(theme);
  return (
    <View
      accessibilityRole="alert"
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: GAP.related,
        paddingHorizontal: space(3),
        paddingVertical: space(2),
        borderRadius: RADIUS.lg,
        borderWidth: 1,
        borderColor: role.destructive,
        backgroundColor: role.container,
      }}
    >
      <Icon name="TriangleAlert" size={ICON["3.5"]} color={role.destructive} />
      <Text style={[textStyles(theme).label, { color: role.destructive, flexShrink: 1 }]}>
        {message}
      </Text>
    </View>
  );
}

const HEADER_ICON_BUTTON_STYLE = {
  width: 28,
  height: 28,
  alignItems: "center",
  justifyContent: "center",
  flexShrink: 0,
  borderRadius: RADIUS.md,
} as const;

const HEADER_ICON_SLOT_STYLE = {
  width: 16,
  height: 16,
  alignItems: "center",
  justifyContent: "center",
} as const;

function RefreshButton({
  theme,
  busy,
  onPress,
}: {
  readonly theme: PluginTheme;
  readonly busy: boolean;
  readonly onPress: () => void;
}) {
  const role = roles(theme);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel="Refresh usage"
      aria-busy={busy}
      disabled={busy}
      onPress={onPress}
      hitSlop={6}
      style={HEADER_ICON_BUTTON_STYLE}
    >
      <View style={HEADER_ICON_SLOT_STYLE}>
        {busy ? (
          <ActivityIndicator
            size={ICON["4"]}
            accessibilityLabel="Refreshing usage"
            color={role.muted}
          />
        ) : (
          <Icon name="RefreshCw" size={ICON["4"]} color={role.muted} />
        )}
      </View>
    </Pressable>
  );
}

function PricesButton({
  theme,
  onPress,
}: {
  readonly theme: PluginTheme;
  readonly onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel="Custom model prices"
      onPress={onPress}
      hitSlop={6}
      style={HEADER_ICON_BUTTON_STYLE}
    >
      <View style={HEADER_ICON_SLOT_STYLE}>
        <Icon name="Tag" size={ICON["4"]} color={roles(theme).muted} />
      </View>
    </Pressable>
  );
}

function useLimitsData(onLimits: boolean) {
  const [requestedHistoryDays, setRequestedHistoryDays] = useState<
    ReadonlySet<QuotaHistoryDays>
  >(() => new Set());
  const requestHistoryDays = useCallback((days: QuotaHistoryDays) => {
    setRequestedHistoryDays((current) => {
      if (current.has(days)) return current;
      const next = new Set(current);
      next.add(days);
      return next;
    });
  }, []);
  const backend = useUsageBackend();
  const { readLimits } = backend;
  const queryClient = useQueryClient();
  // An automatic read: the host answers from its cache and leaves manual sources alone.
  const limits = useQuery({
    queryKey: USAGE_REPORTS_KEY,
    queryFn: readLimits ? () => readUsageReports(queryClient, readLimits) : skipToken,
    staleTime: 60_000,
    gcTime: KEEP_MS,
    enabled: onLimits,
  });
  const refreshLimits = useMutation({
    mutationFn: ({ read, request }: { read: LimitsReader; request: LimitsRequest }) =>
      readUsageReports(queryClient, read, request),
    onSuccess: (data) => queryClient.setQueryData(USAGE_REPORTS_KEY, data),
  });
  // Banked resets come from this plugin's daemon; the limits show without them while they load.
  const listCredits = backend.listResetCredits;
  const credits = useQuery({
    queryKey: ["reset-credits"],
    queryFn: () => listCredits({}),
    staleTime: 60_000,
    gcTime: KEEP_MS,
    enabled: onLimits && Boolean(readLimits),
  });
  // Accounts Paseo does not read. A host on an older plugin has no such RPC and shows none.
  const listLogins = backend.listClaudeLogins;
  const logins = useQuery({
    queryKey: ["claude-logins"],
    queryFn: () => listLogins({}),
    staleTime: 60_000,
    gcTime: KEEP_MS,
    enabled: onLimits && Boolean(readLimits),
    retry: false,
  });
  // Reading these runs `agy`, which Google asks to do only when the user does, so only a refresh.
  const listAntigravityLogins = backend.listAntigravityLogins;
  type AntigravityLogins = Awaited<ReturnType<typeof listAntigravityLogins>>;
  const antigravityLogins = useQuery<AntigravityLogins>({
    queryKey: ["antigravity-logins"],
    queryFn: skipToken,
    gcTime: KEEP_MS,
  });
  const refreshAntigravity = useMutation({
    mutationFn: (email: string | null | undefined) =>
      listAntigravityLogins(email === undefined ? {} : { email }),
    onSuccess: (fresh, email) => {
      queryClient.setQueryData<AntigravityLogins>(["antigravity-logins"], (previous) => ({
        accounts: updateAntigravityLogins(previous?.accounts ?? [], fresh.accounts, email),
      }));
    },
  });
  const readHistory = backend.readQuotaHistory;
  const recordSnapshots = backend.recordQuotaSnapshots;
  const canQueryHistory = onLimits && Boolean(readLimits);
  const prefetchHistoryDays = useCallback(
    (days: QuotaHistoryDays) => {
      if (!canQueryHistory) return;
      void queryClient.prefetchQuery({
        queryKey: ["quota-history", days],
        queryFn: () => readHistory({ days }),
        staleTime: 60_000,
        gcTime: KEEP_MS,
      });
    },
    [canQueryHistory, queryClient, readHistory],
  );
  const [pollingHistoryDays, setPollingHistoryDays] = useState<QuotaHistoryDays | null>(null);
  const backfillIntervalFor = useCallback(
    (days: QuotaHistoryDays) =>
      (query: {
        readonly state: {
          readonly data?: { readonly passiveScanPending?: boolean };
          readonly status?: string;
          readonly error?: unknown;
          readonly fetchFailureCount?: number;
        };
      }) => {
        if (
          query.state.status === "error" ||
          query.state.error != null ||
          (query.state.fetchFailureCount ?? 0) > 0
        ) {
          return false;
        }
        return pollingHistoryDays === days && query.state.data?.passiveScanPending ? 350 : false;
      },
    [pollingHistoryDays],
  );
  const history7 = useQuery({
    queryKey: ["quota-history", 7],
    queryFn: () => readHistory({ days: 7 }),
    staleTime: 60_000,
    gcTime: KEEP_MS,
    enabled: canQueryHistory && requestedHistoryDays.has(7),
    refetchInterval: backfillIntervalFor(7),
    retry: false,
  });
  const history30 = useQuery({
    queryKey: ["quota-history", 30],
    queryFn: () => readHistory({ days: 30 }),
    staleTime: 60_000,
    gcTime: KEEP_MS,
    enabled: canQueryHistory && requestedHistoryDays.has(30),
    refetchInterval: backfillIntervalFor(30),
    retry: false,
  });

  // Only one enabled history query polls during passive backfill (preferring the widest pending
  // range); when it finishes, refresh only sibling queries still holding stale pending data.
  const pending7 = Boolean(
    canQueryHistory && requestedHistoryDays.has(7) && history7.data?.passiveScanPending && !history7.error,
  );
  const pending30 = Boolean(
    canQueryHistory && requestedHistoryDays.has(30) && history30.data?.passiveScanPending && !history30.error,
  );
  const nextPollingDays: QuotaHistoryDays | null = pending30 ? 30 : pending7 ? 7 : null;
  const prevPollingDaysRef = useRef<QuotaHistoryDays | null>(null);
  useEffect(() => {
    const prevDays = prevPollingDaysRef.current;
    const pendingMap: Record<QuotaHistoryDays, boolean> = {
      7: pending7,
      30: pending30,
    };
    if (prevDays !== null && !pendingMap[prevDays]) {
      for (const days of [7, 30] as const) {
        if (days !== prevDays && pendingMap[days]) {
          void queryClient.invalidateQueries({
            queryKey: ["quota-history", days],
            exact: true,
            refetchType: "active",
          });
        }
      }
    }
    prevPollingDaysRef.current = nextPollingDays;
    setPollingHistoryDays(nextPollingDays);
  }, [nextPollingDays, pending7, pending30, queryClient]);

  const anyHistoryRequested = requestedHistoryDays.size > 0;
  const anyHistoryFetching =
    history7.isFetching || history30.isFetching;

  // If a snapshot write completes while an initial/in-flight history query is still running,
  // TanStack Query deduplicates invalidateQueries onto the stale in-flight promise. Defer the
  // refresh until the active fetch settles so the newly persisted snapshot is always read.
  const historyFetchingRef = useRef(false);
  historyFetchingRef.current = anyHistoryFetching;
  const historyDirtyRef = useRef(false);
  const requestHistoryRefresh = useCallback(() => {
    if (historyFetchingRef.current) {
      historyDirtyRef.current = true;
      return;
    }
    void queryClient.invalidateQueries({
      queryKey: ["quota-history"],
      refetchType: anyHistoryRequested ? "active" : "none",
    });
  }, [anyHistoryRequested, queryClient]);

  useEffect(() => {
    if (!anyHistoryRequested || anyHistoryFetching || !historyDirtyRef.current) return;
    historyDirtyRef.current = false;
    void queryClient.invalidateQueries({ queryKey: ["quota-history"] });
  }, [anyHistoryRequested, anyHistoryFetching, queryClient]);

  // Persist snapshots once the reads settle (not mid-stream), updating the dedupe signature only
  // after persistence succeeds so transient failures can retry. A manual refresh publishes no
  // `usage_report_changed`, so this is what records it, on whichever tab it settles. Extra
  // Antigravity logins are awaited so a bare report joins the default account's series.
  const lastRecordedSig = useRef<string>("");
  const inFlightSig = useRef<string>("");
  const limitsSettled =
    !limits.isFetching && !refreshLimits.isPending && !refreshAntigravity.isPending;
  const snapshotProviders = useMemo(
    () =>
      withAntigravityLogins(limits.data?.providers ?? [], antigravityLogins.data?.accounts ?? []),
    [limits.data, antigravityLogins.data],
  );
  useEffect(() => {
    if (!limitsSettled) return;
    const snapshots = providerUsageToQuotaSnapshots(snapshotProviders);
    if (snapshots.length === 0) return;
    const sig = snapshots
      .map(
        (s) =>
          `${s.provider}:${s.accountKey}:${s.windowId}:${Math.round(s.capturedAtMs / 1000)}:${s.remainingPct}`,
      )
      .join("|");
    if (sig === lastRecordedSig.current || sig === inFlightSig.current) return;
    inFlightSig.current = sig;
    void recordSnapshots({ snapshots })
      .then((result) => {
        lastRecordedSig.current = sig;
        if (inFlightSig.current === sig) inFlightSig.current = "";
        if (!result || result.recorded > 0 || result.resetsDetected > 0) {
          requestHistoryRefresh();
        }
      })
      .catch(() => {
        if (inFlightSig.current === sig) inFlightSig.current = "";
      });
  }, [limitsSettled, snapshotProviders, recordSnapshots, requestHistoryRefresh]);

  // Server-side Codex CLI, Claude OAuth & Antigravity CLI reads also persist snapshots into SQLite;
  // consolidate invalidations until in-flight account fetches settle so refresh does not double-fetch history.
  const anyAccountFetching =
    credits.isFetching || logins.isFetching || refreshAntigravity.isPending;
  const lastServerSyncRef = useRef<string>("");
  useEffect(() => {
    if (!onLimits || anyAccountFetching) return;
    if (
      credits.dataUpdatedAt === 0 &&
      logins.dataUpdatedAt === 0 &&
      antigravityLogins.dataUpdatedAt === 0
    ) {
      return;
    }
    const stamp = `${credits.dataUpdatedAt}:${logins.dataUpdatedAt}:${antigravityLogins.dataUpdatedAt}`;
    if (stamp === lastServerSyncRef.current) return;
    lastServerSyncRef.current = stamp;
    requestHistoryRefresh();
  }, [
    onLimits,
    anyAccountFetching,
    credits.dataUpdatedAt,
    logins.dataUpdatedAt,
    antigravityLogins.dataUpdatedAt,
    requestHistoryRefresh,
  ]);

  const quotaHistoryByDays = useMemo<QuotaHistoryByDays>(
    () => ({
      7: { data: history7.data, loading: history7.isLoading, error: history7.error },
      30: { data: history30.data, loading: history30.isLoading, error: history30.error },
    }),
    [
      history7.data,
      history7.isLoading,
      history7.error,
      history30.data,
      history30.isLoading,
      history30.error,
    ],
  );

  const limitsRefreshing = limits.isFetching || refreshLimits.isPending || anyAccountFetching;

  const refresh = useCallback(() => {
    if (!readLimits) return;
    refreshLimits.mutate({ read: readLimits, request: { forceRefresh: true } });
    void credits.refetch();
    void logins.refetch();
    refreshAntigravity.mutate(undefined);
  }, [
    readLimits,
    refreshLimits.mutate,
    credits.refetch,
    logins.refetch,
    refreshAntigravity.mutate,
  ]);

  const refreshAccount = useCallback(
    (reportId: string) => {
      if (!readLimits) return;
      const request = { forceRefresh: true, reportIds: [reportId] };
      refreshLimits.mutate({ read: readLimits, request });
      const target = antigravityTarget(limits.data?.providers ?? [], reportId);
      if (target !== undefined) refreshAntigravity.mutate(target);
    },
    [readLimits, refreshLimits.mutate, limits.data, refreshAntigravity.mutate],
  );

  const accountBusy = refreshLimits.isPending || refreshAntigravity.isPending;
  const pendingReport = accountBusy
    ? (refreshLimits.variables?.request.reportIds?.[0] ?? null)
    : null;
  const accountRefresh = useMemo(
    () => ({ pending: pendingReport, busy: accountBusy, run: refreshAccount }),
    [pendingReport, accountBusy, refreshAccount],
  );

  const redeemed = useCallback(
    (reportId?: string) => {
      void credits.refetch();
      const report = limits.data?.providers.find((usage) => usage.reportId === reportId);
      if (!report || knownProvider(report.providerId) === "claude") void logins.refetch();
      if (reportId !== undefined) refreshAccount(reportId);
    },
    [credits.refetch, logins.refetch, limits.data, refreshAccount],
  );

  return {
    unavailable: !readLimits,
    limits: limits.data,
    credits: credits.data,
    logins: logins.data?.accounts,
    antigravityLogins: antigravityLogins.data?.accounts,
    quotaHistoryByDays,
    requestHistoryDays,
    prefetchHistoryDays,
    accountRefresh,
    redeemed,
    refreshing: limitsRefreshing || anyHistoryFetching,
    error: limits.error ?? refreshLimits.error,
    refresh,
  };
}

function useUsageData(
  host: PluginScreenProps["host"],
  tab: UsageTab,
  range: UsageRange,
  timeZone: string,
  hiddenMachines: readonly string[],
) {
  const onLimits = tab === "limits";
  const usage = useMachineUsage(host, range, timeZone, !onLimits, hiddenMachines);
  const limits = useLimitsData(onLimits);
  return {
    usage: usage.usage,
    machines: usage,
    limitsUnavailable: onLimits && limits.unavailable,
    limits: limits.limits,
    credits: limits.credits,
    logins: limits.logins,
    antigravityLogins: limits.antigravityLogins,
    quotaHistoryByDays: limits.quotaHistoryByDays,
    requestHistoryDays: limits.requestHistoryDays,
    prefetchHistoryDays: limits.prefetchHistoryDays,
    limitsMachine: host.label,
    stale: usage.stale,
    accountRefresh: limits.accountRefresh,
    redeemed: limits.redeemed,
    refreshing: onLimits ? limits.refreshing : usage.refreshing,
    error: onLimits ? limits.error : usage.error,
    refresh: onLimits ? limits.refresh : usage.refresh,
  };
}

type UsageData = ReturnType<typeof useUsageData>;

function ScreenBody({
  caption,
  ...props
}: ContentProps & {
  /** Which machines the figures cover, or which host the limits come from, one fact per line. */
  readonly caption: readonly string[] | null;
}) {
  const { theme } = props;
  const hasCaption = caption !== null && caption.length > 0;
  return (
    <View>
      <View
        accessibilityLiveRegion="polite"
        style={hasCaption ? { gap: GAP.inline, marginBottom: space(4) } : undefined}
      >
        {hasCaption
          ? caption.map((line, index) => (
              <Text key={`${index}:${line}`} style={textStyles(theme).label}>
                {line}
              </Text>
            ))
          : null}
      </View>
      <ScreenContent {...props} />
    </View>
  );
}

interface ContentProps {
  readonly theme: PluginTheme;
  readonly compact: boolean;
  readonly compactPage: boolean;
  readonly tab: UsageTab;
  readonly visible: ReadonlySet<UsageProvider>;
  readonly filter: ScreenFilter;
  readonly onFilterChange: FilterChange;
  readonly range: UsageRange;
  readonly pageSize: PageSize;
  readonly onPageSizeChange: (pageSize: PageSize) => void;
  readonly breakdown: BreakdownView;
  readonly onBreakdownChange: (breakdown: BreakdownView) => void;
  readonly breakdownPage: number;
  readonly onBreakdownPageChange: (page: number) => void;
  readonly breakdownMinHeights: Readonly<Record<string, number>>;
  readonly onBreakdownHeightChange: (key: string, height: number) => void;
  readonly chartStyle: ChartStyle;
  readonly onChartStyleChange: (chartStyle: ChartStyle) => void;
  readonly dayparts: DaypartBoundaries;
  readonly onDaypartsChange: (dayparts: DaypartBoundaries) => void;
  readonly limitDisplayMode: LimitDisplayMode;
  readonly data: UsageData;
  /** The machines the machine filter leaves selected. */
  readonly shown: readonly HostUsage[];
  readonly onSetPrice: (model?: string) => void;
  /** See `useRetentionShortfall`: a number hides every change and says what to keep instead. */
  readonly historyShortfall: number | null | undefined;
  /** The same for the window on screen itself, whose figures then read too low. */
  readonly shownShortfall: number | null | undefined;
  readonly onOpenHistory: () => void;
  readonly onOpenAgent?: (agentId: string) => void;
}

function useComparison(
  span: string,
  earlier: UsageData["machines"]["earlier"],
  historyShortfall: number | null | undefined,
  visible: ReadonlySet<UsageProvider>,
  filter: ScreenFilter,
) {
  return useMemo(() => {
    if (!earlier || historyShortfall !== null) return undefined;
    return comparison(screenFigures(earlier, [], visible, filter), span);
  }, [span, earlier, historyShortfall, visible, filter]);
}

function UsageFigures({
  usage,
  metric,
  ...props
}: Omit<ContentProps, "tab"> & {
  readonly usage: NonNullable<UsageData["usage"]>;
  readonly metric: UsageMetric;
}) {
  const { theme, compact, visible, filter, data, shown } = props;
  const figures = useMemo(
    () => screenFigures(usage.summary, usage.request.periods, visible, filter),
    [usage, visible, filter],
  );
  const span = earlierSpan({
    resolution: usage.request.input.resolution,
    periods: usage.request.periods.length,
  });
  const { historyShortfall, shownShortfall } = props;
  const compared = useComparison(span, data.machines.earlier, historyShortfall, visible, filter);
  const historyNote =
    typeof shownShortfall === "number"
      ? missingUsageNote(shownShortfall)
      : typeof historyShortfall === "number"
        ? retentionNote(historyShortfall, span)
        : undefined;
  const notices = useMemo(
    () => [...usageNotices(usage.summary, visible), ...overrideNotices(shown)],
    [usage, visible, shown],
  );
  const showPending = useDelayedFlag(data.stale, DELAY_MS.pending);
  const handleModelUsage = useCallback(
    (model: Parameters<typeof modelUsage>[3]) =>
      modelUsage(usage.summary, usage.request.periods, filter, model),
    [usage, filter],
  );
  const handleProjectUsage = useCallback(
    (projectKey: string) =>
      projectUsage(usage.summary, usage.request.periods, visible, filter, projectKey),
    [usage, visible, filter],
  );
  const handleProjectAgents = useCallback(
    (projectKey: string) => projectAgents(usage.summary, visible, filter, projectKey, metric),
    [usage, visible, filter, metric],
  );
  return (
    <View style={{ gap: GAP.panel }}>
      <UsageOverview
        theme={theme}
        compact={compact}
        overview={figures.overview}
        projects={figures.projects}
        activity={figures.activity}
        machines={shown}
        metric={metric}
        resolution={usage.request.input.resolution}
        range={props.range}
        filter={filter}
        pageSize={props.pageSize}
        onPageSizeChange={props.onPageSizeChange}
        breakdown={props.breakdown}
        onBreakdownChange={props.onBreakdownChange}
        breakdownPage={props.breakdownPage}
        onBreakdownPageChange={props.onBreakdownPageChange}
        breakdownMinHeights={props.breakdownMinHeights}
        onBreakdownHeightChange={props.onBreakdownHeightChange}
        chartStyle={props.chartStyle}
        onChartStyleChange={props.onChartStyleChange}
        pending={showPending}
        dayparts={props.dayparts}
        onDaypartsChange={props.onDaypartsChange}
        notices={notices}
        onSetPrice={props.onSetPrice}
        comparison={compared}
        historyNote={historyNote}
        onOpenHistory={props.onOpenHistory}
        modelUsage={handleModelUsage}
        projectUsage={handleProjectUsage}
        projectAgents={handleProjectAgents}
        onOpenAgent={props.onOpenAgent}
      />
    </View>
  );
}

function ScreenContent(props: ContentProps) {
  const { theme, tab, visible, data } = props;
  const limitsVisible = useMemo(() => visibleQuotaProviders(props.filter), [props.filter]);
  if (tab !== "limits" && props.shown.length === 0) {
    return <EmptyStateBlock theme={theme} message="Select a machine to see usage." />;
  }
  if (data.limitsUnavailable) {
    return (
      <EmptyStateBlock
        theme={theme}
        message="Usage limits are unavailable in this version of Paseo."
      />
    );
  }
  let content: ReactNode;
  if (tab === "limits" && data.limits) {
    content = (
      <LimitsView
        theme={theme}
        compact={props.compactPage}
        providers={data.limits.providers}
        credits={data.credits}
        logins={data.logins}
        machine={data.limitsMachine}
        antigravityLogins={data.antigravityLogins}
        quotaHistoryByDays={data.quotaHistoryByDays}
        onRequestHistoryDays={data.requestHistoryDays}
        onPrefetchHistoryDays={data.prefetchHistoryDays}
        visible={limitsVisible}
        now={data.limits.now}
        displayMode={props.limitDisplayMode}
        refresh={data.accountRefresh}
        onRedeemed={data.redeemed}
      />
    );
  } else if (tab !== "limits" && data.usage) {
    content = <UsageFigures {...props} usage={data.usage} metric={tab} />;
  } else {
    return data.error ? (
      <EmptyStateBlock theme={theme} message={data.error.message} />
    ) : (
      <LoadingBlock theme={theme} />
    );
  }
  return (
    <View style={{ gap: GAP.section }}>
      {data.error ? <InlineErrorBanner theme={theme} message={data.error.message} /> : null}
      {content}
    </View>
  );
}

const breadcrumb = { ...TEXT.sm, fontWeight: WEIGHT.medium } as const;

/** T3's `WorkspaceBreadcrumbSeparator`: a "/" in `text-icon-muted`. */
function BreadcrumbSeparator({ theme }: { readonly theme: PluginTheme }) {
  return (
    <Text aria-hidden style={[breadcrumb, { color: roles(theme).muted }]}>
      /
    </Text>
  );
}

function ScreenHeader({
  theme,
  mode,
  stacked,
  filter,
  onFilterChange,
  project,
  model,
  controls,
  filters,
  reserveFilterRow = false,
  onLimits,
}: {
  readonly theme: PluginTheme;
  readonly mode: HeaderMode;
  readonly stacked: boolean;
  readonly filter: ScreenFilter;
  readonly onFilterChange: FilterChange;
  /** The current breadcrumb item, after providers; null when there is no project to choose. */
  readonly project: ReactNode;
  /** Optional model filter placed inline in the breadcrumb when no machine filter bar is shown. */
  readonly model?: ReactNode;
  readonly controls: ReactNode;
  /** A second row under the breadcrumb: the machine and model menus. */
  readonly filters: ReactNode;
  /** Reserves the second row height on Limits so switching tabs never shifts content vertically. */
  readonly reserveFilterRow?: boolean;
  readonly onLimits: boolean;
}) {
  const role = roles(theme);
  const compact = mode === "compact";
  const crumbSlot = { flexShrink: 1, minWidth: 0 } as const;
  const filterCrumbs = (
    <>
      <View style={crumbSlot}>
        <ProviderFilter
          theme={theme}
          filter={filter}
          onChange={onFilterChange}
          onLimits={onLimits}
        />
      </View>
      {project ? (
        <>
          <View style={{ flexShrink: 0 }}>
            <BreadcrumbSeparator theme={theme} />
          </View>
          <View style={crumbSlot}>{project}</View>
        </>
      ) : null}
      {model ? (
        <>
          <View style={{ flexShrink: 0 }}>
            <BreadcrumbSeparator theme={theme} />
          </View>
          <View style={crumbSlot}>{model}</View>
        </>
      ) : null}
    </>
  );

  return (
    <View
      style={{
        zIndex: 10,
        paddingLeft: compact ? space(4) : space(5),
        paddingRight: compact ? space(2) : space(3),
        paddingVertical: space(2),
        gap: GAP.related,
        borderBottomWidth: 1,
        borderBottomColor: role.border,
      }}
    >
      {stacked ? (
        <>
          <View
            style={{
              zIndex: 30,
              minHeight: 32,
              gap: GAP.related,
              flexDirection: "row",
              flexWrap: "nowrap",
              alignItems: "center",
              justifyContent: "space-between",
            }}
          >
            <Text
              accessibilityRole="header"
              style={[breadcrumb, { color: role.muted, flexShrink: 0 }]}
            >
              Usage
            </Text>
            {controls}
          </View>
          <View
            role="navigation"
            aria-label="Usage breadcrumb"
            style={{
              zIndex: 20,
              minHeight: 28,
              minWidth: 0,
              flexDirection: "row",
              flexWrap: "nowrap",
              alignItems: "center",
              gap: GAP.inline,
            }}
          >
            {filterCrumbs}
          </View>
        </>
      ) : (
        <View
          style={{
            zIndex: 30,
            minHeight: 32,
            columnGap: compact ? GAP.related : GAP.group,
            flexDirection: "row",
            flexWrap: "nowrap",
            alignItems: "center",
            justifyContent: "space-between",
          }}
        >
          <View
            role="navigation"
            aria-label="Usage breadcrumb"
            style={{
              flexGrow: 1,
              flexShrink: 1,
              flexBasis: 0,
              minWidth: 0,
              flexDirection: "row",
              alignItems: "center",
              gap: GAP.inline,
            }}
          >
            <Text
              accessibilityRole="header"
              style={[breadcrumb, { color: role.muted, flexShrink: 0 }]}
            >
              Usage
            </Text>
            <View style={{ flexShrink: 0 }}>
              <BreadcrumbSeparator theme={theme} />
            </View>
            {filterCrumbs}
          </View>
          {controls}
        </View>
      )}
      {filters ? (
        <View style={{ zIndex: stacked ? 15 : 20, minHeight: space(7) }}>{filters}</View>
      ) : reserveFilterRow ? (
        <View aria-hidden style={{ height: space(7) }} />
      ) : null}
    </View>
  );
}

function ScreenControls({
  theme,
  mode,
  tab,
  range,
  customDays,
  timeZone,
  onTabChange,
  onRangeChange,
  refresh,
}: {
  readonly theme: PluginTheme;
  readonly mode: HeaderMode;
  readonly tab: UsageTab;
  readonly range: UsageRange;
  readonly customDays: DayRange | null;
  readonly timeZone: string;
  readonly onTabChange: (tab: UsageTab) => void;
  readonly onRangeChange: (range: UsageRange) => void;
  readonly refresh: ReactNode;
}) {
  const period =
    tab === "limits" ? null : (
      <UsageRangeControl
        theme={theme}
        compact={mode === "compact"}
        value={range}
        remembered={customDays}
        timeZone={timeZone}
        onChange={onRangeChange}
      />
    );
  if (mode === "compact") {
    return (
      <View
        style={{
          flexDirection: "row",
          alignItems: "center",
          gap: GAP.inline,
          marginLeft: "auto",
          flexShrink: 0,
        }}
      >
        {period}
        <SelectMenu
          theme={theme}
          label="Usage metric"
          options={TAB_OPTIONS}
          value={tab}
          onChange={onTabChange}
        />
        {refresh}
      </View>
    );
  }
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: GAP.related, flexShrink: 0 }}>
      <View
        style={{
          minWidth: RANGE_SLOT_MIN_WIDTH_WIDE,
          alignItems: "flex-end",
          flexShrink: 0,
        }}
      >
        {period}
      </View>
      <Segmented
        theme={theme}
        label="Usage metric"
        options={TAB_OPTIONS}
        value={tab}
        onChange={onTabChange}
      />
      {refresh}
    </View>
  );
}

type ScreenDialogKind =
  { readonly kind: "prices"; readonly model?: string } | { readonly kind: "history" };

function ScreenDialog({
  theme,
  dialog,
  hosts,
  shown,
  localServerId,
  onClose,
}: {
  readonly theme: PluginTheme;
  readonly dialog: ScreenDialogKind;
  readonly hosts: readonly HostUsage[];
  readonly shown: readonly HostUsage[];
  readonly localServerId: string;
  readonly onClose: () => void;
}) {
  const backend = useUsageBackend();
  if (dialog.kind === "prices") {
    return (
      <PriceEditor
        theme={theme}
        hosts={hosts}
        localServerId={localServerId}
        initialSelected={
          shown.length === hosts.length ? null : new Set(shown.map((entry) => entry.serverId))
        }
        initialModel={dialog.model}
        onClose={onClose}
      />
    );
  }
  return (
    <Modal
      title="Usage history"
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <Modal.Content>
        {/* On a narrow screen Paseo renders this outside the screen's own providers. */}
        <UsageBackendContext.Provider value={backend}>
          <Text style={{ color: roles(theme).muted, ...TEXT.sm }}>{HISTORY_INFO}</Text>
          <HistorySettingsCard
            theme={theme}
            machines={priceTargets(shown, () => true)}
            localServerId={localServerId}
          />
        </UsageBackendContext.Provider>
      </Modal.Content>
    </Modal>
  );
}

const PAGE_PADDING: Record<PageDensity, { readonly paddingHorizontal: number; readonly paddingTop: number }> = {
  compact: { paddingHorizontal: space(4), paddingTop: space(5) },
  wide: { paddingHorizontal: space(6), paddingTop: space(7) },
  spacious: { paddingHorizontal: space(8), paddingTop: space(8) },
};

function limitsCaption(hosts: readonly HostUsage[], label: string): readonly string[] | null {
  return hosts.length > 1 ? [`Limits from ${label}`] : null;
}

/** Prices then refresh; fixed slots stay reserved so icons never shift horizontally across tabs. */
function HeaderActions({
  theme,
  data,
  onLimits,
  showPrices,
  onOpenPrices,
}: {
  readonly theme: PluginTheme;
  readonly data: Pick<ContentProps["data"], "limitsUnavailable" | "refreshing" | "refresh">;
  readonly onLimits: boolean;
  readonly showPrices: boolean;
  readonly onOpenPrices: () => void;
}) {
  return (
    <View style={{ flexDirection: "row", alignItems: "center", flexShrink: 0 }}>
      {showPrices ? (
        onLimits ? (
          <View
            aria-hidden
            pointerEvents="none"
            style={[HEADER_ICON_BUTTON_STYLE, { opacity: 0 }]}
          />
        ) : (
          <PricesButton theme={theme} onPress={onOpenPrices} />
        )
      ) : null}
      {data.limitsUnavailable ? (
        <View
          aria-hidden
          pointerEvents="none"
          style={[HEADER_ICON_BUTTON_STYLE, { opacity: 0 }]}
        />
      ) : (
        <RefreshButton theme={theme} busy={data.refreshing} onPress={data.refresh} />
      )}
    </View>
  );
}

/** Breadcrumb project/model menus and the secondary filter row; Limits has no model or filter bar. */
function screenMenus(
  view: {
    readonly theme: PluginTheme;
    readonly hosts: readonly HostUsage[];
    readonly summary: MergedUsageSummary | undefined;
    readonly filter: ScreenFilter;
    readonly timeZone: string;
    readonly screenWidth: number;
    readonly compact: boolean;
    readonly onLimits: boolean;
  },
  onChange: FilterChange,
  onOpenPrices: () => void,
) {
  const { theme, hosts, summary, filter, timeZone, screenWidth, compact, onLimits } = view;
  const labelOf = (dimension: FilterDimension, value: string) =>
    valueLabel(dimension, value, hosts, summary);
  const menu = { theme, filter, labelOf, onChange };
  const hasMachines = hosts.filter((entry) => entry.state !== "not-installed").length > 1;
  const machines = hasMachines ? (
    <MachineFilter
      theme={theme}
      hosts={hosts}
      filter={filter}
      timeZone={timeZone}
      onChange={onChange}
      onOpenModelPrices={onOpenPrices}
    />
  ) : null;
  const showModels = !onLimits && offersModels(summary, filter);
  const inlineModel = showModels && modelFilterInBreadcrumb(screenWidth, compact, hasMachines);
  const model = inlineModel ? (
    <DimensionMenu {...menu} dimension="models" summary={summary} />
  ) : null;
  const showFilterRow = !onLimits && (Boolean(machines) || (showModels && !inlineModel));
  const reserveFilterRow = onLimits && hasMachines;
  return {
    hasMachines,
    reserveFilterRow,
    project: <DimensionMenu {...menu} dimension="projects" summary={summary} />,
    model,
    filters: showFilterRow ? (
      <FilterBar {...menu} machines={machines} summary={summary} showModels={!inlineModel} />
    ) : null,
  };
}

export function UsageScreen({ theme, layout, host, navigation }: PluginScreenProps) {
  const compact = layout.compact;
  const [screenWidth, onScreenLayout, root] = useMeasuredWidth("screen");
  const headerMode = resolveHeaderMode(screenWidth, compact);
  const stackedHeader = headerIsStacked(screenWidth, compact);
  const compactPage = pageIsCompact(screenWidth, compact);
  const density = pageDensity(screenWidth, compact);
  const { preferences, update } = useUsagePreferences();
  const {
    metric: tab,
    customDays,
    limitDisplayMode,
    pageSize,
    breakdown,
    chartStyle,
    dayparts,
    filter,
  } = preferences;
  const shownRange = rangeKey(preferences.range);
  const range = useMemo(() => preferences.range, [shownRange]);
  const scrollRef = useRef<NativeScrollView>(null);
  const [breakdownPage, setBreakdownPage] = useState(1);
  const [breakdownMinHeights, setBreakdownMinHeights] = useState<Readonly<Record<string, number>>>(
    {},
  );
  const onBreakdownHeightChange = useCallback((key: string, height: number) => {
    setBreakdownMinHeights((current) => {
      const prev = current[key] ?? 0;
      if (height <= prev) return current;
      return { ...current, [key]: height };
    });
  }, []);
  const setTab = useCallback(
    (metric: UsageTab) => {
      if (metric !== tab) {
        scrollRef.current?.scrollTo?.({ y: 0, animated: false });
      }
      update({ metric });
    },
    [tab, update],
  );
  const setRange = useCallback(
    (next: UsageRange) => {
      setBreakdownPage(1);
      update(typeof next === "string" ? { range: next } : { range: next, customDays: next });
    },
    [update],
  );
  const setPageSize = useCallback(
    (next: PageSize) => {
      setBreakdownPage(1);
      update({ pageSize: next });
    },
    [update],
  );
  const setBreakdown = useCallback(
    (next: BreakdownView) => {
      setBreakdownPage(1);
      update({ breakdown: next });
    },
    [update],
  );
  const setChartStyle = useCallback((next: ChartStyle) => update({ chartStyle: next }), [update]);
  const setDayparts = useCallback(
    (next: DaypartBoundaries) => update({ dayparts: next }),
    [update],
  );
  const setFilter = useCallback(
    (next: ScreenFilter) => {
      setBreakdownPage(1);
      update({ filter: next });
    },
    [update],
  );
  const visible = useMemo(() => visibleProviders(filter), [filter]);
  const [dialog, setDialog] = useState<ScreenDialogKind | null>(null);
  const timeZone = useMemo(localTimeZone, []);
  const data = useUsageData(host, tab, range, timeZone, filter.machines);
  const { hosts, merged } = data.machines;
  const shown = useMemo(
    () => hosts.filter((entry) => isShown(filter, "machines", entry.serverId)),
    [hosts, filter],
  );
  const onLimits = tab === "limits";
  const needed = data.usage?.request.historyDays;
  const historyShortfall = useRetentionShortfall(host.id, needed?.compared);
  const shownShortfall = useRetentionShortfall(host.id, needed?.shown);
  useUsageShortcuts(root, onLimits, (shortcut) =>
    shortcut.kind === "tab" ? setTab(shortcut.tab) : setRange(shortcut.range),
  );
  const caption = onLimits
    ? limitsCaption(hosts, host.label)
    : machineNotice(shown, merged, timeZone);
  const openAgent = navigation?.openAgent;
  const onOpenAgent = useMemo(() => {
    if (!openAgent) return undefined;
    return (agentId: string) => {
      openAgent({ agentId, serverId: host.id });
    };
  }, [openAgent, host.id]);
  const openPrices = useCallback(() => setDialog({ kind: "prices" }), []);
  const handleSetPrice = useCallback((model?: string) => setDialog({ kind: "prices", model }), []);
  const handleOpenHistory = useCallback(() => setDialog({ kind: "history" }), []);
  const handleCloseDialog = useCallback(() => setDialog(null), []);
  const menus = screenMenus(
    {
      theme,
      hosts,
      summary: data.usage?.summary,
      filter,
      timeZone,
      screenWidth,
      compact,
      onLimits,
    },
    setFilter,
    openPrices,
  );
  const refresh = (
    <HeaderActions
      theme={theme}
      data={data}
      onLimits={onLimits}
      showPrices={!menus.hasMachines}
      onOpenPrices={openPrices}
    />
  );
  const controls = (
    <ScreenControls
      theme={theme}
      mode={headerMode}
      tab={tab}
      range={range}
      customDays={customDays}
      timeZone={timeZone}
      onTabChange={setTab}
      onRangeChange={setRange}
      refresh={refresh}
    />
  );

  return (
    <RedactionProvider masked={preferences.maskEmails}>
      <OverlayHost>
        <View
          ref={root}
          onLayout={onScreenLayout}
          style={{ flex: 1, backgroundColor: roles(theme).background }}
        >
        <ScreenHeader
          theme={theme}
          mode={headerMode}
          stacked={stackedHeader}
          filter={filter}
          onFilterChange={setFilter}
          project={menus.project}
          model={menus.model}
          controls={controls}
          filters={menus.filters}
          reserveFilterRow={menus.reserveFilterRow}
          onLimits={onLimits}
        />
        <ScrollView
          ref={scrollRef}
          style={[
            { flex: 1 },
            Platform.OS === "web" ? ({ scrollbarGutter: "stable" } as unknown as ViewStyle) : null,
          ]}
          contentContainerStyle={{ alignItems: "center" }}
        >
          <View
            style={{
              width: "100%",
              maxWidth: PAGE_MAX_WIDTH,
              ...PAGE_PADDING[density],
              paddingBottom: space(12),
            }}
          >
            <ScreenBody
              theme={theme}
              compact={compact}
              compactPage={compactPage}
              tab={tab}
              visible={visible}
              filter={filter}
              onFilterChange={setFilter}
              range={range}
              pageSize={pageSize}
              onPageSizeChange={setPageSize}
              breakdown={breakdown}
              onBreakdownChange={setBreakdown}
              breakdownPage={breakdownPage}
              onBreakdownPageChange={setBreakdownPage}
              breakdownMinHeights={breakdownMinHeights}
              onBreakdownHeightChange={onBreakdownHeightChange}
              chartStyle={chartStyle}
              onChartStyleChange={setChartStyle}
              dayparts={dayparts}
              onDaypartsChange={setDayparts}
              limitDisplayMode={limitDisplayMode}
              data={data}
              caption={caption}
              shown={shown}
              onSetPrice={handleSetPrice}
              historyShortfall={historyShortfall}
              shownShortfall={shownShortfall}
              onOpenHistory={handleOpenHistory}
              onOpenAgent={onOpenAgent}
            />
          </View>
        </ScrollView>
        {dialog ? (
          <ScreenDialog
            theme={theme}
            dialog={dialog}
            hosts={hosts}
            shown={shown}
            localServerId={host.id}
            onClose={handleCloseDialog}
          />
        ) : null}
      </View>
      </OverlayHost>
    </RedactionProvider>
  );
}
