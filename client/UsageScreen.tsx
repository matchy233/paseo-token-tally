// Ported from T3 Code (MIT, Copyright (c) 2026 T3 Tools Inc.):
// apps/web/src/components/usage/UsagePage.tsx (header, filters and page layout).
import type { PluginTheme } from "@getpaseo/plugin";
import { type PluginScreenProps, usePaseo, useRpc } from "@getpaseo/plugin/client";
import { Icon, Modal, ScrollView } from "@getpaseo/plugin/client/ui";
import {
  keepPreviousData,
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
import { listAntigravityLoginLimits } from "../shared/antigravityLimits.js";
import { listClaudeLoginLimits } from "../shared/claudeLimits.js";
import { getQuotaHistory, recordQuotaSnapshots } from "../shared/quotaHistory.js";
import { listResetCredits } from "../shared/resetCredits.js";
import type { UsageProvider } from "../shared/usage.js";
import {
  knownProvider,
  type MergedUsageSummary,
  PROVIDER_LABELS,
  PROVIDER_ORDER,
  type UsageMetric,
  usageNotices,
} from "./aggregate.js";
import { withAntigravityLogins } from "./antigravityLogins.js";
import { DimensionMenu, FilterBar, offersModels } from "./FilterBar.js";
import { HistorySettingsView } from "./HistorySettings.js";
import { comparison, earlierSpan, retentionNote } from "./comparison.js";
import type { DaypartBoundaries } from "./dayparts.js";
import { modelUsage, projectAgents, projectUsage, screenFigures } from "./figures.js";
import { buildAccountProfiles, limitsModel } from "./limitCards.js";
import { type LimitsReader, limitsReader } from "./limitsReader.js";
import { LimitsView } from "./LimitsView.js";
import type { HostUsage } from "./hosts.js";
import { OverlayHost } from "./Dialog.js";
import { MachineFilter } from "./MachineFilter.js";
import { machineNotice } from "./machines.js";
import { overrideNotices, priceTargets } from "./priceEditor.js";
import type { PageSize } from "./pagination.js";
import { PlanUsageHistoryChart } from "./PlanUsageHistoryChart.js";
import { PriceEditor } from "./PriceEditorModal.js";
import { ProviderMark } from "./providers.js";
import { providerUsageToQuotaSnapshots } from "./quotaSnapshots.js";
import { accountEmail } from "./resetCredits.js";
import { roles, space, TEXT, WEIGHT } from "./scale.js";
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
} from "./screenFilter.js";
import type { UsageTab } from "./shortcuts.js";
import {
  type HeaderMode,
  MODEL_BREADCRUMB_MIN_WIDTH,
  modelFilterInBreadcrumb,
  PAGE_MAX_WIDTH,
  type PageDensity,
  pageDensity,
  pageIsCompact,
  resolveHeaderMode,
} from "./responsive.js";
import { FilterMenu, Segmented, SelectMenu, textStyles, useMeasuredWidth } from "./ui.js";
import { UsageOverview } from "./UsageOverview.js";
import { KEEP_MS, useMachineUsage } from "./useMachineUsage.js";
import type { BreakdownView, ChartStyle, LimitsScope } from "./usagePreferences.js";
import { useUsagePreferences } from "./useUsagePreferences.js";
import { useRetentionShortfall } from "./useRetentionShortfall.js";
import { useUsageShortcuts } from "./useUsageShortcuts.js";
import { earlierWindow, localTimeZone, RANGE_OPTIONS, type UsageRange } from "./window.js";

type FilterChange = (next: ScreenFilter) => void;

const TAB_OPTIONS = [
  { value: "cost", label: "Cost" },
  { value: "tokens", label: "Tokens" },
  { value: "limits", label: "Limits" },
] as const;

type LimitsScopeKey = "now" | "7" | "30";

const LIMITS_SCOPE_OPTIONS = [
  { value: "now", label: "Now" },
  { value: "7", label: "7d" },
  { value: "30", label: "30d" },
] as const;

const RANGE_SLOT_MIN_WIDTH_WIDE = 296;
const RANGE_SLOT_MIN_WIDTH_COMPACT = 92;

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

function limitsScopeFromKey(key: LimitsScopeKey): LimitsScope {
  if (key === "7") return 7;
  if (key === "30") return 30;
  return "now";
}

function ProviderFilter({
  theme,
  filter,
  onChange,
}: {
  readonly theme: PluginTheme;
  readonly filter: ScreenFilter;
  readonly onChange: FilterChange;
}) {
  const all = allShown(filter, "providers", PROVIDER_ORDER);
  const labelOf = (_: string, provider: string) => PROVIDER_LABELS[provider as UsageProvider];
  return (
    <FilterMenu
      theme={theme}
      label={filterLabel("providers", PROVIDER_ORDER, filter.providers, labelOf)}
      accessibilityLabel="Filter providers"
      all={{
        label: "All providers",
        checked: all,
        onPress: () => onChange(showAll(filter, "providers", PROVIDER_ORDER, !all)),
      }}
      options={PROVIDER_ORDER.map((provider) => {
        const shown = isShown(filter, "providers", provider);
        return {
          key: provider,
          label: PROVIDER_LABELS[provider],
          checked: shown,
          onPress: () => onChange(showValue(filter, "providers", provider, !shown)),
          leading: <ProviderMark provider={provider} size={14} theme={theme} />,
        };
      })}
    />
  );
}

function LoadingBlock({ theme }: { readonly theme: PluginTheme }) {
  return (
    <View style={{ minHeight: 320, alignItems: "center", justifyContent: "center", gap: 8 }}>
      <ActivityIndicator color={theme.colors.foregroundMuted} />
      <Text accessibilityLiveRegion="polite" style={textStyles(theme).muted}>
        Loading usage…
      </Text>
    </View>
  );
}

function EmptyStateBlock({ theme, message }: { readonly theme: PluginTheme; readonly message: string }) {
  return (
    <View style={{ minHeight: 320, alignItems: "center", justifyContent: "center", padding: 16 }}>
      <Text style={textStyles(theme).muted}>{message}</Text>
    </View>
  );
}

function InlineErrorBanner({ theme, message }: { readonly theme: PluginTheme; readonly message: string }) {
  return (
    <View
      accessibilityRole="alert"
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: 8,
        paddingHorizontal: 12,
        paddingVertical: 8,
        borderRadius: 8,
        borderWidth: 1,
        borderColor: theme.colors.statusDanger,
        backgroundColor: theme.colors.surface1,
      }}
    >
      <Icon name="TriangleAlert" size={14} color={theme.colors.statusDanger} />
      <Text style={[textStyles(theme).label, { color: theme.colors.statusDanger, flexShrink: 1 }]}>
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
  borderRadius: 6,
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
            size={16}
            accessibilityLabel="Refreshing usage"
            color={theme.colors.foregroundMuted}
          />
        ) : (
          <Icon name="RefreshCw" size={16} color={theme.colors.foregroundMuted} />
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
        <Icon name="Tag" size={16} color={theme.colors.foregroundMuted} />
      </View>
    </Pressable>
  );
}

function useLimitsData(onLimits: boolean, limitsScope: LimitsScope) {
  const historyEnabled = onLimits && limitsScope !== "now";
  const historyDays: 7 | 30 = limitsScope === 7 ? 7 : 30;
  const readLimits = limitsReader(usePaseo());
  const queryClient = useQueryClient();
  // Read the reports Paseo has already captured from the host's cache via `providers.listUsage()`.
  const limitsKey = ["usage-reports"] as const;
  const limits = useQuery({
    queryKey: limitsKey,
    queryFn: readLimits ?? skipToken,
    staleTime: 60_000,
    gcTime: KEEP_MS,
    enabled: onLimits,
  });
  const refreshLimits = useMutation({
    mutationFn: (read: LimitsReader) => read(),
    onSuccess: (data) => queryClient.setQueryData(limitsKey, data),
  });
  // Banked resets come from this plugin's daemon; the limits show without them while they load.
  const listCredits = useRpc(listResetCredits);
  const credits = useQuery({
    queryKey: ["reset-credits"],
    queryFn: () => listCredits({}),
    staleTime: 60_000,
    gcTime: KEEP_MS,
    enabled: onLimits && Boolean(readLimits),
  });
  // Accounts Paseo does not read. A host on an older plugin has no such RPC and shows none.
  const listLogins = useRpc(listClaudeLoginLimits);
  const logins = useQuery({
    queryKey: ["claude-logins"],
    queryFn: () => listLogins({}),
    staleTime: 60_000,
    gcTime: KEEP_MS,
    enabled: onLimits && Boolean(readLimits),
    retry: false,
  });
  const listAntigravityLogins = useRpc(listAntigravityLoginLimits);
  const antigravityLogins = useQuery({
    queryKey: ["antigravity-logins"],
    queryFn: () => listAntigravityLogins({}),
    staleTime: 60_000,
    gcTime: KEEP_MS,
    enabled: onLimits && Boolean(readLimits),
    retry: false,
  });
  const readHistory = useRpc(getQuotaHistory);
  const recordSnapshots = useRpc(recordQuotaSnapshots);
  const history = useQuery({
    queryKey: ["quota-history", historyDays],
    queryFn: () => readHistory({ days: historyDays }),
    placeholderData: keepPreviousData,
    staleTime: 60_000,
    gcTime: KEEP_MS,
    enabled: historyEnabled && Boolean(readLimits),
    retry: false,
  });

  // If a snapshot write completes while an initial/in-flight history query is still running,
  // TanStack Query deduplicates invalidateQueries onto the stale in-flight promise. Defer the
  // refresh until the active fetch settles so the newly persisted snapshot is always read.
  const historyFetchingRef = useRef(false);
  historyFetchingRef.current = history.isFetching;
  const historyDirtyRef = useRef(false);
  const requestHistoryRefresh = useCallback(() => {
    if (historyFetchingRef.current) {
      historyDirtyRef.current = true;
      return;
    }
    void queryClient.invalidateQueries({
      queryKey: ["quota-history"],
      refetchType: historyEnabled ? "active" : "none",
    });
  }, [historyEnabled, queryClient]);

  useEffect(() => {
    if (!historyEnabled || history.isFetching || !historyDirtyRef.current) return;
    historyDirtyRef.current = false;
    void queryClient.invalidateQueries({ queryKey: ["quota-history"] });
  }, [historyEnabled, history.isFetching, queryClient]);

  // Persist snapshots Paseo reports once the read settles (not mid-stream), updating the
  // dedupe signature only after persistence succeeds so transient failures can retry.
  // Hold bare Antigravity reports until `antigravityLogins` settles so they enrich with the
  // default account email instead of creating a separate un-emailed `"antigravity"` series.
  const lastRecordedSig = useRef<string>("");
  const inFlightSig = useRef<string>("");
  const limitsSettled = !limits.isFetching && !refreshLimits.isPending;
  const snapshotProviders = useMemo(() => {
    if (!limits.data) return [];
    const accounts = antigravityLogins.data?.accounts;
    if (accounts && accounts.length > 0) {
      return withAntigravityLogins(limits.data.providers, accounts);
    }
    if (antigravityLogins.isPending) {
      return limits.data.providers.filter(
        (usage) =>
          knownProvider(usage.providerId) !== "antigravity" ||
          accountEmail(usage.displayName) !== undefined,
      );
    }
    return limits.data.providers;
  }, [limits.data, antigravityLogins.data, antigravityLogins.isPending]);
  useEffect(() => {
    if (!onLimits || !limitsSettled || !limits.data) return;
    const snapshots = providerUsageToQuotaSnapshots(snapshotProviders, limits.data.now);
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
      .then(() => {
        lastRecordedSig.current = sig;
        if (inFlightSig.current === sig) inFlightSig.current = "";
        requestHistoryRefresh();
      })
      .catch(() => {
        if (inFlightSig.current === sig) inFlightSig.current = "";
      });
  }, [onLimits, limitsSettled, limits.data, snapshotProviders, recordSnapshots, requestHistoryRefresh]);

  // Server-side Codex CLI, Claude OAuth & Antigravity CLI reads also persist snapshots into SQLite;
  // refresh history once those queries finish so the chart stays in sync regardless of request order.
  const lastServerSyncRef = useRef<string>("");
  useEffect(() => {
    if (!onLimits) return;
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
    credits.dataUpdatedAt,
    logins.dataUpdatedAt,
    antigravityLogins.dataUpdatedAt,
    requestHistoryRefresh,
  ]);

  return {
    unavailable: !readLimits,
    limits: limits.data,
    credits: credits.data,
    logins: logins.data?.accounts,
    antigravityLogins: antigravityLogins.data?.accounts,
    quotaHistory: history.data,
    quotaHistoryLoading: history.isLoading,
    quotaHistoryError: history.error,
    refreshing:
      limits.isFetching ||
      refreshLimits.isPending ||
      credits.isFetching ||
      logins.isFetching ||
      antigravityLogins.isFetching ||
      (historyEnabled && history.isFetching),
    error: limits.error ?? refreshLimits.error,
    refresh: () => {
      if (!readLimits) return;
      refreshLimits.mutate(readLimits);
      void credits.refetch();
      void logins.refetch();
      void antigravityLogins.refetch();
      if (historyEnabled) void history.refetch();
    },
  };
}

function useUsageData(
  host: PluginScreenProps["host"],
  tab: UsageTab,
  range: UsageRange,
  timeZone: string,
  hiddenMachines: readonly string[],
  limitsScope: LimitsScope,
) {
  const onLimits = tab === "limits";
  const usage = useMachineUsage(host, range, timeZone, !onLimits, hiddenMachines);
  const limits = useLimitsData(onLimits, limitsScope);
  return {
    usage: usage.usage,
    machines: usage,
    limitsUnavailable: onLimits && limits.unavailable,
    limits: limits.limits,
    credits: limits.credits,
    logins: limits.logins,
    antigravityLogins: limits.antigravityLogins,
    quotaHistory: limits.quotaHistory,
    quotaHistoryLoading: limits.quotaHistoryLoading,
    quotaHistoryError: limits.quotaHistoryError,
    stale: usage.stale,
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
        style={hasCaption ? { gap: 2, marginBottom: 16 } : undefined}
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
  readonly quotaChartStyle: ChartStyle;
  readonly onQuotaChartStyleChange: (chartStyle: ChartStyle) => void;
  readonly dayparts: DaypartBoundaries;
  readonly onDaypartsChange: (dayparts: DaypartBoundaries) => void;
  readonly limitsScope: LimitsScope;
  readonly data: UsageData;
  /** The machines the machine filter leaves selected. */
  readonly shown: readonly HostUsage[];
  readonly onSetPrice: (model?: string) => void;
  /** See `useRetentionShortfall`: a number hides every change and says what to keep instead. */
  readonly historyShortfall: number | null | undefined;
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
  const { historyShortfall } = props;
  const compared = useComparison(span, data.machines.earlier, historyShortfall, visible, filter);
  const notices = useMemo(
    () => [...usageNotices(usage.summary, visible), ...overrideNotices(shown)],
    [usage, visible, shown],
  );
  const showPending = useDelayedFlag(data.stale, 300);
  return (
    <View style={{ position: "relative", gap: 24 }}>
      {showPending ? (
        <View
          pointerEvents="none"
          accessibilityLiveRegion="polite"
          style={{
            position: "absolute",
            top: 0,
            right: 0,
            zIndex: 5,
            flexDirection: "row",
            alignItems: "center",
            gap: 6,
          }}
        >
          <ActivityIndicator size={12} color={theme.colors.foregroundMuted} />
          <Text style={textStyles(theme).label}>Updating…</Text>
        </View>
      ) : null}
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
        dayparts={props.dayparts}
        onDaypartsChange={props.onDaypartsChange}
        notices={notices}
        onSetPrice={props.onSetPrice}
        comparison={compared}
        historyNote={
          typeof historyShortfall === "number" ? retentionNote(historyShortfall, span) : undefined
        }
        onOpenHistory={props.onOpenHistory}
        modelUsage={(model) => modelUsage(usage.summary, usage.request.periods, filter, model)}
        projectUsage={(projectKey) =>
          projectUsage(usage.summary, usage.request.periods, visible, filter, projectKey)
        }
        projectAgents={(projectKey) =>
          projectAgents(usage.summary, visible, filter, projectKey, metric)
        }
        onOpenAgent={props.onOpenAgent}
      />
    </View>
  );
}

function LimitsHistoryPanel({
  theme,
  compact,
  visible,
  days,
  chartStyle,
  onChartStyleChange,
  data,
}: {
  readonly theme: PluginTheme;
  readonly compact: boolean;
  readonly visible: ReadonlySet<UsageProvider>;
  readonly days: 7 | 30;
  readonly chartStyle: ChartStyle;
  readonly onChartStyleChange: (style: ChartStyle) => void;
  readonly data: UsageData;
}) {
  const now = data.limits?.now ?? Date.now();
  const accountProfiles = useMemo(() => {
    if (!data.limits) return undefined;
    const { pools } = limitsModel(
      data.limits.providers,
      visible,
      now,
      data.credits,
      data.logins,
      data.antigravityLogins,
    );
    return buildAccountProfiles(pools);
  }, [data.limits, data.credits, data.logins, data.antigravityLogins, visible, now]);
  return (
    <PlanUsageHistoryChart
      theme={theme}
      compact={compact}
      series={data.quotaHistory?.series ?? []}
      visible={visible}
      days={days}
      chartStyle={chartStyle}
      onChartStyleChange={onChartStyleChange}
      now={now}
      loading={data.quotaHistoryLoading}
      error={data.quotaHistoryError}
      accountProfiles={accountProfiles}
    />
  );
}

function ScreenContent(props: ContentProps) {
  const { theme, tab, visible, limitsScope, data } = props;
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
  if (tab === "limits") {
    if (limitsScope !== "now") {
      return (
        <View style={{ gap: 16 }}>
          {data.error ? <InlineErrorBanner theme={theme} message={data.error.message} /> : null}
          <LimitsHistoryPanel
            theme={theme}
            compact={props.compactPage}
            visible={visible}
            days={limitsScope}
            chartStyle={props.quotaChartStyle}
            onChartStyleChange={props.onQuotaChartStyleChange}
            data={data}
          />
        </View>
      );
    }
    if (!data.limits) {
      return data.error ? (
        <EmptyStateBlock theme={theme} message={data.error.message} />
      ) : (
        <LoadingBlock theme={theme} />
      );
    }
    return (
      <View style={{ gap: 16 }}>
        {data.error ? <InlineErrorBanner theme={theme} message={data.error.message} /> : null}
        <LimitsView
          theme={theme}
          compact={props.compactPage}
          providers={data.limits.providers}
          credits={data.credits}
          logins={data.logins}
          antigravityLogins={data.antigravityLogins}
          visible={visible}
          now={data.limits.now}
          refreshing={data.refreshing}
          onRedeemed={data.refresh}
        />
      </View>
    );
  }
  if (!data.usage) {
    return data.error ? (
      <EmptyStateBlock theme={theme} message={data.error.message} />
    ) : (
      <LoadingBlock theme={theme} />
    );
  }
  return (
    <View style={{ gap: 16 }}>
      {data.error ? <InlineErrorBanner theme={theme} message={data.error.message} /> : null}
      <UsageFigures {...props} usage={data.usage} metric={tab} />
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
  filter,
  onFilterChange,
  project,
  model,
  controls,
  filters,
  reserveFilterRow = false,
}: {
  readonly theme: PluginTheme;
  readonly mode: HeaderMode;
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
}) {
  const role = roles(theme);
  const compact = mode === "compact";
  const crumbSlot = { flexShrink: 1, minWidth: 0 } as const;
  return (
    <View
      style={{
        zIndex: 10,
        paddingLeft: compact ? 16 : 20,
        paddingRight: compact ? 8 : 12,
        paddingVertical: 8,
        gap: 8,
        borderBottomWidth: 1,
        borderBottomColor: theme.colors.border,
      }}
    >
      <View
        style={{
          zIndex: 30,
          minHeight: 32,
          columnGap: compact ? space(2) : space(3),
          rowGap: space(1.5),
          flexDirection: "row",
          flexWrap: compact ? "wrap" : "nowrap",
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
            flexBasis: compact ? 200 : 0,
            minWidth: 0,
            flexDirection: "row",
            alignItems: "center",
            gap: compact ? space(1.5) : space(3),
            zIndex: 20,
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
          <View style={crumbSlot}>
            <ProviderFilter theme={theme} filter={filter} onChange={onFilterChange} />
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
        </View>
        {controls}
      </View>
      {filters ? (
        <View style={{ zIndex: 20, minHeight: space(7) }}>{filters}</View>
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
  limitsScope,
  onTabChange,
  onRangeChange,
  onLimitsScopeChange,
  refresh,
}: {
  readonly theme: PluginTheme;
  readonly mode: HeaderMode;
  readonly tab: UsageTab;
  readonly range: UsageRange;
  readonly limitsScope: LimitsScope;
  readonly onTabChange: (tab: UsageTab) => void;
  readonly onRangeChange: (range: UsageRange) => void;
  readonly onLimitsScopeChange: (scope: LimitsScope) => void;
  readonly refresh: ReactNode;
}) {
  const scopeKey = String(limitsScope) as LimitsScopeKey;
  if (mode === "compact") {
    return (
      <View
        style={{
          flexDirection: "row",
          alignItems: "center",
          gap: 4,
          marginLeft: "auto",
          flexShrink: 0,
          zIndex: 30,
        }}
      >
        <View
          style={{
            minWidth: RANGE_SLOT_MIN_WIDTH_COMPACT,
            alignItems: "flex-end",
            flexShrink: 0,
          }}
        >
          {tab === "limits" ? (
            <SelectMenu
              theme={theme}
              label="Limits scope"
              options={LIMITS_SCOPE_OPTIONS}
              value={scopeKey}
              onChange={(next) => onLimitsScopeChange(limitsScopeFromKey(next))}
            />
          ) : (
            <SelectMenu
              theme={theme}
              label="Usage period"
              options={RANGE_OPTIONS}
              value={range}
              onChange={onRangeChange}
            />
          )}
        </View>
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
    <View style={{ flexDirection: "row", alignItems: "center", gap: 8, flexShrink: 0, zIndex: 30 }}>
      <View
        style={{
          minWidth: RANGE_SLOT_MIN_WIDTH_WIDE,
          alignItems: "flex-end",
          flexShrink: 0,
        }}
      >
        {tab === "limits" ? (
          <Segmented
            theme={theme}
            label="Limits scope"
            options={LIMITS_SCOPE_OPTIONS}
            value={scopeKey}
            onChange={(next) => onLimitsScopeChange(limitsScopeFromKey(next))}
          />
        ) : (
          <Segmented
            theme={theme}
            label="Usage period"
            options={RANGE_OPTIONS}
            value={range}
            onChange={onRangeChange}
          />
        )}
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
        <HistorySettingsView
          theme={theme}
          machines={priceTargets(shown, () => true)}
          localServerId={localServerId}
        />
      </Modal.Content>
    </Modal>
  );
}

const PAGE_PADDING: Record<PageDensity, { readonly paddingHorizontal: number; readonly paddingTop: number }> = {
  compact: { paddingHorizontal: 16, paddingTop: 20 },
  wide: { paddingHorizontal: 24, paddingTop: 28 },
  spacious: { paddingHorizontal: 32, paddingTop: 32 },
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
  const reserveFilterRow =
    onLimits && (hasMachines || (screenWidth > 0 && screenWidth < MODEL_BREADCRUMB_MIN_WIDTH));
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
  const [screenWidth, onScreenLayout] = useMeasuredWidth("screen");
  const headerMode = resolveHeaderMode(screenWidth, compact);
  const compactPage = pageIsCompact(screenWidth, compact);
  const density = pageDensity(screenWidth, compact);
  const { preferences, update } = useUsagePreferences();
  const {
    metric: tab,
    range,
    limitsScope,
    pageSize,
    breakdown,
    chartStyle,
    quotaChartStyle,
    dayparts,
    filter,
  } = preferences;
  const scrollRef = useRef<NativeScrollView>(null);
  const [breakdownPage, setBreakdownPage] = useState(1);
  const [breakdownMinHeights, setBreakdownMinHeights] = useState<Readonly<Record<string, number>>>(
    {},
  );
  const onBreakdownHeightChange = (key: string, height: number) => {
    setBreakdownMinHeights((current) => {
      const prev = current[key] ?? 0;
      if (height <= prev) return current;
      return { ...current, [key]: height };
    });
  };
  const setTab = (metric: UsageTab) => {
    if (metric !== tab) {
      scrollRef.current?.scrollTo?.({ y: 0, animated: false });
    }
    update({ metric });
  };
  const setRange = (next: UsageRange) => {
    setBreakdownPage(1);
    update({ range: next });
  };
  const setLimitsScope = (next: LimitsScope) => update({ limitsScope: next });
  const setPageSize = (next: PageSize) => {
    setBreakdownPage(1);
    update({ pageSize: next });
  };
  const setBreakdown = (next: BreakdownView) => {
    setBreakdownPage(1);
    update({ breakdown: next });
  };
  const setChartStyle = (next: ChartStyle) => update({ chartStyle: next });
  const setQuotaChartStyle = (next: ChartStyle) => update({ quotaChartStyle: next });
  const setDayparts = (next: DaypartBoundaries) => update({ dayparts: next });
  const setFilter = (next: ScreenFilter) => {
    setBreakdownPage(1);
    update({ filter: next });
  };
  const visible = useMemo(() => visibleProviders(filter), [filter]);
  const [dialog, setDialog] = useState<ScreenDialogKind | null>(null);
  const timeZone = useMemo(localTimeZone, []);
  const data = useUsageData(host, tab, range, timeZone, filter.machines, limitsScope);
  const { hosts, merged } = data.machines;
  const shown = hosts.filter((entry) => isShown(filter, "machines", entry.serverId));
  const onLimits = tab === "limits";
  const earlierSince = data.usage && Date.parse(earlierWindow(data.usage.request.input).since);
  const historyShortfall = useRetentionShortfall(merged.counted, host.id, earlierSince);
  const root = useRef<View>(null);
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
  const openPrices = () => setDialog({ kind: "prices" });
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
      limitsScope={limitsScope}
      onTabChange={setTab}
      onRangeChange={setRange}
      onLimitsScopeChange={setLimitsScope}
      refresh={refresh}
    />
  );

  return (
    <OverlayHost>
      <View
        ref={root}
        onLayout={onScreenLayout}
        style={{ flex: 1, backgroundColor: theme.colors.surface0 }}
      >
        <ScreenHeader
          theme={theme}
          mode={headerMode}
          filter={filter}
          onFilterChange={setFilter}
          project={menus.project}
          model={menus.model}
          controls={controls}
          filters={menus.filters}
          reserveFilterRow={menus.reserveFilterRow}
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
              paddingBottom: 48,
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
              quotaChartStyle={quotaChartStyle}
              onQuotaChartStyleChange={setQuotaChartStyle}
              dayparts={dayparts}
              onDaypartsChange={setDayparts}
              limitsScope={limitsScope}
              data={data}
              caption={caption}
              shown={shown}
              onSetPrice={(model) => setDialog({ kind: "prices", model })}
              historyShortfall={historyShortfall}
              onOpenHistory={() => setDialog({ kind: "history" })}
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
            onClose={() => setDialog(null)}
          />
        ) : null}
      </View>
    </OverlayHost>
  );
}
