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
import { ActivityIndicator, Platform, Pressable, Text, View, type ViewStyle } from "react-native";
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
import { modelUsage, projectUsage, screenFigures } from "./figures.js";
import { type LimitsReader, limitsReader } from "./limitsReader.js";
import { LimitsView } from "./LimitsView.js";
import type { HostUsage } from "./hosts.js";
import { OverlayHost } from "./Dialog.js";
import { MachineFilter } from "./MachineFilter.js";
import { machineNotice } from "./machines.js";
import { overrideNotices, priceTargets } from "./priceEditor.js";
import type { PageSize } from "./pagination.js";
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
import type { BreakdownView, ChartStyle } from "./usagePreferences.js";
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
    <View style={{ height: 320, alignItems: "center", justifyContent: "center", gap: 8 }}>
      <ActivityIndicator color={theme.colors.foregroundMuted} />
      <Text accessibilityLiveRegion="polite" style={textStyles(theme).muted}>
        Loading usage…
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

function useLimitsData(onLimits: boolean, historyDays: 7 | 30) {
  const readLimits = limitsReader(usePaseo());
  const queryClient = useQueryClient();
  // Read the reports Paseo has already captured, as its own app does: from the host's cache, and
  // each report as it arrives where the app streams them.
  const limitsKey = ["usage-reports"] as const;
  const fetchLimits = (read: LimitsReader, forceRefresh: boolean) =>
    read(forceRefresh, (partial) => queryClient.setQueryData(limitsKey, partial));
  const limits = useQuery({
    queryKey: limitsKey,
    queryFn: readLimits ? () => fetchLimits(readLimits, false) : skipToken,
    staleTime: 60_000,
    gcTime: KEEP_MS,
    enabled: onLimits,
  });
  const refreshLimits = useMutation({
    mutationFn: (read: LimitsReader) => fetchLimits(read, true),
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
    enabled: onLimits && Boolean(readLimits),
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
    void queryClient.invalidateQueries({ queryKey: ["quota-history"] });
  }, [queryClient]);

  useEffect(() => {
    if (!onLimits || history.isFetching || !historyDirtyRef.current) return;
    historyDirtyRef.current = false;
    void queryClient.invalidateQueries({ queryKey: ["quota-history"] });
  }, [onLimits, history.isFetching, queryClient]);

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
      history.isFetching,
    error: limits.error ?? refreshLimits.error,
    refresh: () => {
      if (!readLimits) return;
      refreshLimits.mutate(readLimits);
      void credits.refetch();
      void logins.refetch();
      void antigravityLogins.refetch();
      void history.refetch();
    },
  };
}

function useUsageData(
  host: PluginScreenProps["host"],
  tab: UsageTab,
  range: UsageRange,
  timeZone: string,
  hiddenMachines: readonly string[],
  historyDays: 7 | 30,
) {
  const onLimits = tab === "limits";
  const usage = useMachineUsage(host, range, timeZone, !onLimits, hiddenMachines);
  const limits = useLimitsData(onLimits, historyDays);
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
  const content = <ScreenContent {...props} />;
  if (!caption) return content;
  return (
    <View style={{ gap: 16 }}>
      <View accessibilityLiveRegion="polite" style={{ gap: 2 }}>
        {caption.map((line, index) => (
          <Text key={`${index}:${line}`} style={textStyles(theme).label}>
            {line}
          </Text>
        ))}
      </View>
      {content}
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
  readonly chartStyle: ChartStyle;
  readonly onChartStyleChange: (chartStyle: ChartStyle) => void;
  readonly dayparts: DaypartBoundaries;
  readonly onDaypartsChange: (dayparts: DaypartBoundaries) => void;
  readonly historyDays: 7 | 30;
  readonly onHistoryDaysChange: (days: 7 | 30) => void;
  readonly data: UsageData;
  /** The machines the machine filter leaves selected. */
  readonly shown: readonly HostUsage[];
  readonly onSetPrice: (model?: string) => void;
  /** See `useRetentionShortfall`: a number hides every change and says what to keep instead. */
  readonly historyShortfall: number | null | undefined;
  readonly onOpenHistory: () => void;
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
  return (
    <View style={{ opacity: data.stale ? 0.5 : 1, gap: 24 }}>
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
      />
    </View>
  );
}

function ScreenContent(props: ContentProps) {
  const { theme, compact, tab, visible, data } = props;
  if (tab !== "limits" && props.shown.length === 0) {
    return <Text style={textStyles(theme).muted}>Select a machine to see usage.</Text>;
  }
  if (data.limitsUnavailable) {
    return (
      <Text style={textStyles(theme).muted}>
        Usage limits are unavailable in this version of Paseo.
      </Text>
    );
  }
  if (data.error) {
    return (
      <Text style={[textStyles(theme).muted, { color: theme.colors.statusDanger }]}>
        {data.error.message}
      </Text>
    );
  }
  if (tab === "limits") {
    return data.limits ? (
      <LimitsView
        theme={theme}
        compact={props.compactPage}
        providers={data.limits.providers}
        credits={data.credits}
        logins={data.logins}
        antigravityLogins={data.antigravityLogins}
        quotaHistory={data.quotaHistory}
        quotaHistoryLoading={data.quotaHistoryLoading}
        quotaHistoryError={data.quotaHistoryError}
        historyDays={props.historyDays}
        onHistoryDaysChange={props.onHistoryDaysChange}
        visible={visible}
        now={data.limits.now}
        onRedeemed={data.refresh}
      />
    ) : (
      <LoadingBlock theme={theme} />
    );
  }
  if (!data.usage) return <LoadingBlock theme={theme} />;
  return <UsageFigures {...props} usage={data.usage} metric={tab} />;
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
      {filters ? <View style={{ zIndex: 20 }}>{filters}</View> : null}
    </View>
  );
}

function ScreenControls({
  theme,
  mode,
  tab,
  range,
  onTabChange,
  onRangeChange,
  refresh,
}: {
  readonly theme: PluginTheme;
  readonly mode: HeaderMode;
  readonly tab: UsageTab;
  readonly range: UsageRange;
  readonly onTabChange: (tab: UsageTab) => void;
  readonly onRangeChange: (range: UsageRange) => void;
  readonly refresh: ReactNode;
}) {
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
        {tab === "limits" ? null : (
          <SelectMenu
            theme={theme}
            label="Usage period"
            options={RANGE_OPTIONS}
            value={range}
            onChange={onRangeChange}
          />
        )}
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
      {tab === "limits" ? null : (
        <Segmented
          theme={theme}
          label="Usage period"
          options={RANGE_OPTIONS}
          value={range}
          onChange={onRangeChange}
        />
      )}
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

/** Prices then refresh; Limits has no prices, and no refresh when the app cannot read limits. */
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
  const refresh = data.limitsUnavailable ? null : (
    <RefreshButton theme={theme} busy={data.refreshing} onPress={data.refresh} />
  );
  if (onLimits || !showPrices) return refresh;
  return (
    <View style={{ flexDirection: "row", alignItems: "center" }}>
      <PricesButton theme={theme} onPress={onOpenPrices} />
      {refresh}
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
  return {
    hasMachines,
    project: <DimensionMenu {...menu} dimension="projects" summary={summary} />,
    model,
    filters: showFilterRow ? (
      <FilterBar {...menu} machines={machines} summary={summary} showModels={!inlineModel} />
    ) : null,
  };
}

export function UsageScreen({ theme, layout, host }: PluginScreenProps) {
  const compact = layout.compact;
  const [screenWidth, onScreenLayout] = useMeasuredWidth("screen");
  const headerMode = resolveHeaderMode(screenWidth, compact);
  const compactPage = pageIsCompact(screenWidth, compact);
  const density = pageDensity(screenWidth, compact);
  const { preferences, update } = useUsagePreferences();
  const { metric: tab, range, pageSize, breakdown, chartStyle, dayparts, filter } = preferences;
  const setTab = (metric: UsageTab) => update({ metric });
  const setRange = (next: UsageRange) => update({ range: next });
  const setPageSize = (next: PageSize) => update({ pageSize: next });
  const setBreakdown = (next: BreakdownView) => update({ breakdown: next });
  const setChartStyle = (next: ChartStyle) => update({ chartStyle: next });
  const setDayparts = (next: DaypartBoundaries) => update({ dayparts: next });
  const setFilter = (next: ScreenFilter) => update({ filter: next });
  const visible = useMemo(() => visibleProviders(filter), [filter]);
  const [dialog, setDialog] = useState<ScreenDialogKind | null>(null);
  const [historyDays, setHistoryDays] = useState<7 | 30>(30);
  const timeZone = useMemo(localTimeZone, []);
  const data = useUsageData(host, tab, range, timeZone, filter.machines, historyDays);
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
      onTabChange={setTab}
      onRangeChange={setRange}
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
        />
        <ScrollView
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
              chartStyle={chartStyle}
              onChartStyleChange={setChartStyle}
              dayparts={dayparts}
              onDaypartsChange={setDayparts}
              historyDays={historyDays}
              onHistoryDaysChange={setHistoryDays}
              data={data}
              caption={caption}
              shown={shown}
              onSetPrice={(model) => setDialog({ kind: "prices", model })}
              historyShortfall={historyShortfall}
              onOpenHistory={() => setDialog({ kind: "history" })}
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
