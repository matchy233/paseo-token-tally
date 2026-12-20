// Ported from T3 Code (MIT, Copyright (c) 2026 T3 Tools Inc.):
// apps/web/src/components/usage/UsagePage.tsx (header, filters and page layout).
import type { PluginTheme } from "@getpaseo/plugin";
import { type PluginScreenProps, useSettings } from "@getpaseo/plugin/client";
import { Icon, Modal, ScrollView } from "@getpaseo/plugin/client/ui";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { ActivityIndicator, Pressable, Text, View } from "react-native";
import { usageAccessSettings } from "../shared/usageAccessSettings.js";
import type { UsageProvider } from "../shared/usage.js";
import { UsageAccessGate } from "./UsageAccessPrompt.js";
import {
  type MergedUsageSummary,
  PROVIDER_LABELS,
  PROVIDER_ORDER,
  type UsageMetric,
  usageNotices,
} from "./aggregate.js";
import { DimensionMenu, FilterBar, offersModels } from "./FilterBar.js";
import { HistorySettingsView } from "./HistorySettings.js";
import { comparison, earlierSpan, retentionNote } from "./comparison.js";
import type { DaypartBoundaries } from "./dayparts.js";
import { modelUsage, projectUsage, screenFigures } from "./figures.js";
import type { HostUsage } from "./hosts.js";
import { OverlayHost } from "./Dialog.js";
import { MachineFilter } from "./MachineFilter.js";
import { machineNotice } from "./machines.js";
import { overrideNotices, priceTargets } from "./priceEditor.js";
import type { PageSize } from "./pagination.js";
import { PriceEditor } from "./PriceEditorModal.js";
import { ProviderMark } from "./providers.js";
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
import { FilterMenu, Segmented, SelectMenu, textStyles } from "./ui.js";
import { UsageOverview } from "./UsageOverview.js";
import { useMachineUsage } from "./useMachineUsage.js";
import type { BreakdownView, ChartStyle } from "./usagePreferences.js";
import { useUsagePreferences } from "./useUsagePreferences.js";
import { useRetentionShortfall } from "./useRetentionShortfall.js";
import { useUsageShortcuts } from "./useUsageShortcuts.js";
import {
  allTimePeriods,
  earlierWindow,
  localTimeZone,
  RANGE_OPTIONS,
  type UsageRange,
} from "./window.js";

type FilterChange = (next: ScreenFilter) => void;

const TAB_OPTIONS = [
  { value: "cost", label: "Cost" },
  { value: "tokens", label: "Tokens" },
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
      style={{ padding: 6, borderRadius: 6 }}
    >
      {busy ? (
        <ActivityIndicator
          accessibilityLabel="Refreshing usage"
          color={theme.colors.foregroundMuted}
        />
      ) : (
        <Icon name="RefreshCw" size={16} color={theme.colors.foregroundMuted} />
      )}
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
      style={{ padding: 6, borderRadius: 6 }}
    >
      <Icon name="Tag" size={16} color={theme.colors.foregroundMuted} />
    </Pressable>
  );
}

function useUsageData(
  host: PluginScreenProps["host"],
  range: UsageRange,
  timeZone: string,
  hiddenMachines: readonly string[],
  accessAnswered: boolean,
  accessKey: string,
) {
  const usage = useMachineUsage(host, range, timeZone, accessAnswered, hiddenMachines, accessKey);
  return {
    usage: usage.usage,
    machines: usage,
    stale: usage.stale,
    refreshing: usage.refreshing,
    error: usage.error,
    refresh: usage.refresh,
  };
}

type UsageData = ReturnType<typeof useUsageData>;

function ScreenBody({
  caption,
  ...props
}: ContentProps & {
  /** Which machines the figures cover, one fact per line. */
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
  const { theme, compact, visible, filter, data, shown, range } = props;
  const periods = useMemo(
    () =>
      range === "all"
        ? allTimePeriods(usage.summary.buckets, visible, usage.request.periods.at(-1) ?? "")
        : usage.request.periods,
    [range, usage, visible],
  );
  const figures = useMemo(
    () => screenFigures(usage.summary, periods, visible, filter),
    [usage, periods, visible, filter],
  );
  const span = earlierSpan({
    resolution: usage.request.input.resolution,
    periods: periods.length,
  });
  const { historyShortfall } = props;
  const earlier = range === "all" ? undefined : data.machines.earlier;
  const compared = useComparison(span, earlier, historyShortfall, visible, filter);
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
        modelUsage={(model) => modelUsage(usage.summary, periods, filter, model)}
        projectUsage={(projectKey) =>
          projectUsage(usage.summary, periods, visible, filter, projectKey)
        }
      />
    </View>
  );
}

function ScreenContent(props: ContentProps) {
  const { theme, data } = props;
  if (props.shown.length === 0) {
    return <Text style={textStyles(theme).muted}>Select a machine to see usage.</Text>;
  }
  if (data.error) {
    return (
      <Text style={[textStyles(theme).muted, { color: theme.colors.statusDanger }]}>
        {data.error.message}
      </Text>
    );
  }
  if (!data.usage) return <LoadingBlock theme={theme} />;
  return <UsageFigures {...props} usage={data.usage} metric={props.tab} />;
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
        <SelectMenu
          theme={theme}
          label="Usage period"
          options={RANGE_OPTIONS}
          value={range}
          onChange={onRangeChange}
        />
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
      <Segmented
        theme={theme}
        label="Usage period"
        options={RANGE_OPTIONS}
        value={range}
        onChange={onRangeChange}
      />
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

/** Prices then refresh. */
function HeaderActions({
  theme,
  data,
  showPrices,
  onOpenPrices,
}: {
  readonly theme: PluginTheme;
  readonly data: Pick<ContentProps["data"], "refreshing" | "refresh">;
  readonly showPrices: boolean;
  readonly onOpenPrices: () => void;
}) {
  const refresh = <RefreshButton theme={theme} busy={data.refreshing} onPress={data.refresh} />;
  if (!showPrices) return refresh;
  return (
    <View style={{ flexDirection: "row", alignItems: "center" }}>
      <PricesButton theme={theme} onPress={onOpenPrices} />
      {refresh}
    </View>
  );
}

/** Breadcrumb project/model menus and the secondary filter row. */
function screenMenus(
  view: {
    readonly theme: PluginTheme;
    readonly hosts: readonly HostUsage[];
    readonly summary: MergedUsageSummary | undefined;
    readonly filter: ScreenFilter;
    readonly timeZone: string;
    readonly screenWidth: number;
    readonly compact: boolean;
  },
  onChange: FilterChange,
  onOpenPrices: () => void,
) {
  const { theme, hosts, summary, filter, timeZone, screenWidth, compact } = view;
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
  const showModels = offersModels(summary, filter);
  const inlineModel = showModels && modelFilterInBreadcrumb(screenWidth, compact, hasMachines);
  const model = inlineModel ? (
    <DimensionMenu {...menu} dimension="models" summary={summary} />
  ) : null;
  const showFilterRow = Boolean(machines) || (showModels && !inlineModel);
  return {
    hasMachines,
    project: <DimensionMenu {...menu} dimension="projects" summary={summary} />,
    model,
    filters: showFilterRow ? (
      <FilterBar {...menu} machines={machines} summary={summary} showModels={!inlineModel} />
    ) : null,
  };
}

export function UsageScreen({ theme, layout, host, params }: PluginScreenProps) {
  const compact = layout.compact;
  const [screenWidth, setScreenWidth] = useState(0);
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
  const access = useSettings(usageAccessSettings);
  const accessReady = access.status === "ready";
  const accessAnswered = accessReady && access.values.answered;
  const accessKey =
    accessReady && access.values.answered
      ? PROVIDER_ORDER.filter((provider) => access.values.allowed[provider]).join(",")
      : "";
  const accessAllowed = useMemo(
    () => new Set((accessKey ? accessKey.split(",") : []) as UsageProvider[]),
    [accessKey],
  );
  const requested = useRef<string | null>(null);
  const paramsKey = JSON.stringify(params);
  useEffect(() => {
    if (requested.current === paramsKey) return;
    requested.current = paramsKey;
    const requestedTab = params["tab"];
    if (requestedTab !== "cost" && requestedTab !== "tokens") return;
    update({ metric: requestedTab });
    // Applies one opened screen's params once; preferences changes must not re-apply them.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [paramsKey]);
  const filterVisible = useMemo(() => visibleProviders(filter), [filter]);
  const visible = useMemo(
    () => new Set([...filterVisible].filter((provider) => accessAllowed.has(provider))),
    [filterVisible, accessAllowed],
  );
  const [dialog, setDialog] = useState<ScreenDialogKind | null>(null);
  const timeZone = useMemo(localTimeZone, []);
  const data = useUsageData(host, range, timeZone, filter.machines, accessAnswered, accessKey);
  const { hosts, merged } = data.machines;
  const shown = hosts.filter((entry) => isShown(filter, "machines", entry.serverId));
  const earlierSince =
    data.usage && range !== "all"
      ? Date.parse(earlierWindow(data.usage.request.input).since)
      : undefined;
  const historyShortfall = useRetentionShortfall(merged.counted, host.id, earlierSince);
  const root = useRef<View>(null);
  useUsageShortcuts(root, (shortcut) =>
    shortcut.kind === "tab" ? setTab(shortcut.tab) : setRange(shortcut.range),
  );
  if (access.status !== "ready" || !access.values.answered) {
    return (
      <View style={{ flex: 1, backgroundColor: theme.colors.surface0 }}>
        <ScrollView style={{ flex: 1 }} contentContainerStyle={{ alignItems: "center" }}>
          <View
            style={{
              width: "100%",
              maxWidth: 460,
              paddingHorizontal: compact ? 16 : 24,
              paddingTop: compact ? 20 : 32,
              paddingBottom: 48,
            }}
          >
            <UsageAccessGate theme={theme} settings={access} />
          </View>
        </ScrollView>
      </View>
    );
  }
  const caption = machineNotice(shown, merged, timeZone);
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
    },
    setFilter,
    openPrices,
  );
  const refresh = (
    <HeaderActions
      theme={theme}
      data={data}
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
        onLayout={(event) => setScreenWidth(Math.floor(event.nativeEvent.layout.width))}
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
        <ScrollView style={{ flex: 1 }} contentContainerStyle={{ alignItems: "center" }}>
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
