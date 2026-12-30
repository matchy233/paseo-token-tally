// Ported from T3 Code (MIT, Copyright (c) 2026 T3 Tools Inc.):
// apps/web/src/components/usage/UsagePage.tsx (header, filters and page layout).
import type { PluginTheme } from "@getpaseo/plugin";
import type { PluginScreenProps } from "@getpaseo/plugin/client";
import { Icon, Modal, ScrollView } from "@getpaseo/plugin/client/ui";
import { type ComponentProps, Fragment, type ReactNode, useMemo, useRef, useState } from "react";
import {
  Platform,
  type ScrollView as NativeScrollView,
  Text,
  View,
  type ViewStyle,
} from "react-native";
import {
  type MergedUsageSummary,
  PROVIDER_LABELS,
  PROVIDER_ORDER,
  QUOTA_PROVIDER_ORDER,
  usageNotices,
} from "./aggregate.js";
import { useBreakdownHeights } from "./breakdownLayout.js";
import { comparison, earlierSpan, missingUsageNote, retentionNote } from "./comparison.js";
import type { DaypartBoundaries } from "./dayparts.js";
import { OverlayHost } from "./Dialog.js";
import { modelUsage, projectAgents, projectUsage, screenFigures } from "./figures.js";
import { ChoiceFilter, DimensionMenu, FilterBar, offersModels } from "./FilterBar.js";
import { HISTORY_INFO, HistorySettingsCard } from "./HistorySettings.js";
import type { HostUsage } from "./hosts.js";
import { IconButton } from "./IconButton.js";
import { LimitsView } from "./LimitsView.js";
import { MachineFilter } from "./MachineFilter.js";
import { machineNotice } from "./machines.js";
import { SelectMenu } from "./menu.js";
import type { PageSize } from "./pagination.js";
import { overrideNotices, priceTargets } from "./priceEditor.js";
import { PriceEditor } from "./PriceEditorModal.js";
import { ProviderMark } from "./providers.js";
import { RedactionProvider } from "./RedactedText.js";
import { PAGE_MAX_WIDTH, pageLayout } from "./responsive.js";
import { DELAY_MS, GAP, ICON, RADIUS, roles, space } from "./scale.js";
import {
  type FilterDimension,
  isShown,
  type ScreenFilter,
  valueLabel,
  visibleProviders,
  visibleQuotaProviders,
} from "./screenFilter.js";
import type { UsageTab } from "./shortcuts.js";
import { font, row, spread } from "./style.js";
import {
  LoadingState,
  PAGE_STATE,
  Segmented,
  textStyles,
  useDelayedFlag,
  useMeasuredWidth,
} from "./ui.js";
import { UsageBackendContext, useUsageBackend } from "./usageBackend.js";
import { UsageOverview } from "./UsageOverview.js";
import type { BreakdownView, ChartStyle } from "./usagePreferences.js";
import { UsageRangeControl } from "./UsageRangeControl.js";
import { useLimitsData } from "./useLimitsData.js";
import { type UsageAnswer, useMachineUsage } from "./useMachineUsage.js";
import { useRetentionShortfall } from "./useRetentionShortfall.js";
import { useUsagePreferences } from "./useUsagePreferences.js";
import { useUsageShortcuts } from "./useUsageShortcuts.js";
import { localTimeZone, type UsageRange } from "./window.js";

const TAB_OPTIONS = [
  { value: "cost", label: "Cost" },
  { value: "tokens", label: "Tokens" },
  { value: "limits", label: "Limits" },
] as const;

const PERIOD_MIN_WIDTH = 320;

function ErrorBanner({
  theme,
  message,
}: {
  readonly theme: PluginTheme;
  readonly message: string;
}) {
  const role = roles(theme);
  return (
    <View
      accessibilityRole="alert"
      style={row(GAP.related, {
        paddingHorizontal: space(3),
        paddingVertical: space(2),
        borderRadius: RADIUS.lg,
        borderWidth: 1,
        borderColor: role.destructive,
        backgroundColor: role.container,
      })}
    >
      <Icon name="TriangleAlert" size={ICON["3.5"]} color={role.destructive} />
      <Text style={font(role.destructive, "xs", undefined, { flexShrink: 1 })}>{message}</Text>
    </View>
  );
}

type FiguresProps = Omit<
  ComponentProps<typeof UsageOverview>,
  | "machines"
  | "overview"
  | "projects"
  | "activity"
  | "resolution"
  | "pending"
  | "notices"
  | "comparison"
  | "historyNote"
  | "modelUsage"
  | "projectUsage"
  | "projectAgents"
> & {
  readonly machines: readonly HostUsage[];
  readonly answer: UsageAnswer;
  readonly earlier: MergedUsageSummary | undefined;
  /** The answer is another range's, kept on screen while this one loads. */
  readonly stale: boolean;
  /** See `useRetentionShortfall`, for this window and the one before it. */
  readonly missingHere: number | null | undefined;
  readonly missingEarlier: number | null | undefined;
};

function UsageFigures({
  answer,
  earlier,
  stale,
  missingHere,
  missingEarlier,
  ...view
}: FiguresProps) {
  const { filter, machines, metric } = view;
  const { summary, request } = answer;
  const { periods } = request;
  const { resolution } = request.input;
  const visible = useMemo(() => visibleProviders(filter), [filter]);
  const span = earlierSpan({ resolution, periods: periods.length });
  const compared = useMemo(
    () =>
      earlier && missingEarlier === null
        ? comparison(screenFigures(earlier, [], visible, filter), span)
        : undefined,
    [span, earlier, missingEarlier, visible, filter],
  );
  const figures = useMemo(
    () => ({
      ...screenFigures(summary, periods, visible, filter),
      modelUsage: (model: Parameters<typeof modelUsage>[3]) =>
        modelUsage(summary, periods, filter, model),
      projectUsage: (key: string) => projectUsage(summary, periods, visible, filter, key),
    }),
    [summary, periods, visible, filter],
  );
  const agents = useMemo(
    () => (key: string) => projectAgents(summary, visible, filter, key, metric),
    [summary, visible, filter, metric],
  );
  const notices = useMemo(
    () => [...usageNotices(summary, visible), ...overrideNotices(machines)],
    [summary, visible, machines],
  );
  return (
    <UsageOverview
      {...view}
      {...figures}
      projectAgents={agents}
      resolution={resolution}
      pending={useDelayedFlag(stale, DELAY_MS.pending)}
      notices={notices}
      comparison={compared}
      historyNote={
        typeof missingHere === "number"
          ? missingUsageNote(missingHere)
          : typeof missingEarlier === "number"
            ? retentionNote(missingEarlier, span)
            : undefined
      }
    />
  );
}

/** T3's breadcrumb of filter menus with the controls beside it, or above it on a narrow screen. */
function ScreenHeader({
  theme,
  page,
  onLimits,
  hosts,
  hasMachines,
  summary,
  filter,
  timeZone,
  onFilterChange,
  onOpenPrices,
  children,
}: {
  readonly theme: PluginTheme;
  readonly page: ReturnType<typeof pageLayout>;
  readonly onLimits: boolean;
  readonly hosts: readonly HostUsage[];
  readonly hasMachines: boolean;
  readonly summary: MergedUsageSummary | undefined;
  readonly filter: ScreenFilter;
  readonly timeZone: string;
  readonly onFilterChange: (next: ScreenFilter) => void;
  readonly onOpenPrices: () => void;
  readonly children: ReactNode;
}) {
  const role = roles(theme);
  const { stacked } = page;
  const compact = page.headerMode === "compact";
  const menu = {
    theme,
    filter,
    summary,
    onChange: onFilterChange,
    labelOf: (dimension: FilterDimension, value: string) =>
      valueLabel(dimension, value, hosts, summary),
  };
  const crumb = font(role.muted, "sm", "medium", { flexShrink: 0 });
  const title = (
    <Text accessibilityRole="header" style={crumb}>
      Usage
    </Text>
  );
  const menus = [
    <ChoiceFilter
      theme={theme}
      filter={filter}
      onChange={onFilterChange}
      dimension="providers"
      choices={(onLimits ? QUOTA_PROVIDER_ORDER : PROVIDER_ORDER).map((provider) => ({
        value: provider,
        label: PROVIDER_LABELS[provider],
        leading: <ProviderMark provider={provider} size={ICON["3.5"]} theme={theme} />,
      }))}
    />,
    <DimensionMenu {...menu} dimension="projects" />,
    // With several machines the model menu stands beside theirs, in the row below.
    !onLimits && !hasMachines && offersModels(summary, filter) ? (
      <DimensionMenu {...menu} dimension="models" />
    ) : null,
  ];
  const breadcrumb = (
    <View
      role="navigation"
      aria-label="Usage breadcrumb"
      style={row(GAP.inline, {
        minWidth: 0,
        ...(stacked ? { zIndex: 20, minHeight: space(7) } : { flex: 1 }),
      })}
    >
      {stacked ? null : title}
      {menus.map((item, index) =>
        item ? (
          <Fragment key={index}>
            {stacked && index === 0 ? null : (
              <Text aria-hidden style={crumb}>
                /
              </Text>
            )}
            <View style={{ flexShrink: 1, minWidth: 0 }}>{item}</View>
          </Fragment>
        ) : null,
      )}
    </View>
  );
  return (
    <View
      style={{
        zIndex: 10,
        paddingLeft: space(compact ? 4 : 5),
        paddingRight: space(compact ? 2 : 3),
        paddingVertical: space(2),
        gap: GAP.related,
        borderBottomWidth: 1,
        borderBottomColor: role.border,
      }}
    >
      <View style={spread(compact ? GAP.related : GAP.group, { zIndex: 30, minHeight: space(8) })}>
        {stacked ? title : breadcrumb}
        {children}
      </View>
      {stacked ? breadcrumb : null}
      {hasMachines ? (
        // Limits keep the row's height, so that switching tabs never moves the page.
        <View
          aria-hidden={onLimits || undefined}
          style={{ zIndex: stacked ? 15 : 20, minHeight: space(7) }}
        >
          {onLimits ? null : (
            <FilterBar
              {...menu}
              machines={
                <MachineFilter
                  theme={theme}
                  hosts={hosts}
                  filter={filter}
                  timeZone={timeZone}
                  onChange={onFilterChange}
                  onOpenModelPrices={onOpenPrices}
                />
              }
            />
          )}
        </View>
      ) : null}
    </View>
  );
}

type OpenDialog =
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
  readonly dialog: OpenDialog;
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
          shown.length === hosts.length ? null : new Set(shown.map(({ serverId }) => serverId))
        }
        initialModel={dialog.model}
        onClose={onClose}
      />
    );
  }
  return (
    <Modal title="Usage history" open onOpenChange={(open) => (open ? undefined : onClose())}>
      <Modal.Content>
        {/* On a narrow screen Paseo renders this outside the screen's own providers. */}
        <UsageBackendContext.Provider value={backend}>
          <Text style={font(roles(theme).muted, "sm")}>{HISTORY_INFO}</Text>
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

export function UsageScreen({ theme, layout, host, navigation }: PluginScreenProps) {
  const { compact } = layout;
  const [screenWidth, onLayout, root] = useMeasuredWidth("screen");
  const page = pageLayout(screenWidth, compact);
  const compactHeader = page.headerMode === "compact";
  const { preferences, update } = useUsagePreferences();
  const { metric: tab, range, filter } = preferences;
  const onLimits = tab === "limits";
  const timeZone = useMemo(localTimeZone, []);
  const usage = useMachineUsage(host, range, timeZone, !onLimits, filter.machines);
  const limits = useLimitsData(onLimits);
  const { refreshing, error, refresh } = onLimits ? limits : usage;
  const { hosts } = usage;
  const hasMachines = hosts.filter(({ state }) => state !== "not-installed").length > 1;
  const shown = useMemo(
    () => hosts.filter(({ serverId }) => isShown(filter, "machines", serverId)),
    [hosts, filter],
  );
  const limitsVisible = useMemo(() => visibleQuotaProviders(filter), [filter]);
  const needed = usage.usage?.request.historyDays;
  const missingHere = useRetentionShortfall(host.id, needed?.shown);
  const missingEarlier = useRetentionShortfall(host.id, needed?.compared);
  const scroll = useRef<NativeScrollView>(null);
  const [breakdownPage, setBreakdownPage] = useState(1);
  const [breakdownMinHeights, onBreakdownHeightChange] = useBreakdownHeights();
  const [dialog, setDialog] = useState<OpenDialog | null>(null);

  const setTab = (metric: UsageTab) => {
    if (metric !== tab) scroll.current?.scrollTo?.({ y: 0, animated: false });
    update({ metric });
  };
  const setRange = (next: UsageRange) => {
    setBreakdownPage(1);
    update(typeof next === "string" ? { range: next } : { range: next, customDays: next });
  };
  const setFilter = (next: ScreenFilter) => {
    setBreakdownPage(1);
    update({ filter: next });
  };
  const openPrices = () => setDialog({ kind: "prices" });
  const openAgent = navigation?.openAgent;
  const actions = useMemo(
    () => ({
      onPageSizeChange: (pageSize: PageSize) => update({ pageSize }),
      onBreakdownChange: (breakdown: BreakdownView) => update({ breakdown }),
      onChartStyleChange: (chartStyle: ChartStyle) => update({ chartStyle }),
      onDaypartsChange: (dayparts: DaypartBoundaries) => update({ dayparts }),
      onSetPrice: (model?: string) => setDialog({ kind: "prices", model }),
      onOpenHistory: () => setDialog({ kind: "history" }),
      onOpenAgent: openAgent && ((agentId: string) => openAgent({ agentId, serverId: host.id })),
    }),
    [update, openAgent, host.id],
  );
  useUsageShortcuts(root, onLimits, (shortcut) =>
    shortcut.kind === "tab" ? setTab(shortcut.tab) : setRange(shortcut.range),
  );

  // Which host the limits come from, or which machines the figures cover, one fact per line.
  const caption = onLimits
    ? hosts.length > 1 && [`Limits from ${host.label}`]
    : machineNotice(shown, usage.merged, timeZone);
  const content = onLimits
    ? limits.reading && (
        <LimitsView
          theme={theme}
          compact={page.compactPage}
          reading={limits.reading}
          limits={limits}
          machine={host.label}
          visible={limitsVisible}
          displayMode={preferences.limitDisplayMode}
        />
      )
    : usage.usage && (
        <UsageFigures
          theme={theme}
          compact={compact}
          answer={usage.usage}
          earlier={usage.earlier}
          stale={usage.stale}
          missingHere={missingHere}
          missingEarlier={missingEarlier}
          machines={shown}
          metric={tab}
          range={range}
          filter={filter}
          pageSize={preferences.pageSize}
          breakdown={preferences.breakdown}
          breakdownPage={breakdownPage}
          onBreakdownPageChange={setBreakdownPage}
          breakdownMinHeights={breakdownMinHeights}
          onBreakdownHeightChange={onBreakdownHeightChange}
          chartStyle={preferences.chartStyle}
          dayparts={preferences.dayparts}
          {...actions}
        />
      );
  const nothing =
    onLimits && limits.unavailable
      ? "Usage limits are unavailable in this version of Paseo."
      : !onLimits && shown.length === 0
        ? "Select a machine to see usage."
        : content
          ? undefined
          : error?.message;

  const period = onLimits ? null : (
    <UsageRangeControl
      theme={theme}
      compact={compactHeader}
      value={range}
      remembered={preferences.customDays}
      timeZone={timeZone}
      onChange={setRange}
    />
  );
  const Tabs = compactHeader ? SelectMenu : Segmented;
  return (
    <RedactionProvider masked={preferences.maskEmails}>
      <OverlayHost>
        <View
          ref={root}
          onLayout={onLayout}
          style={{ flex: 1, backgroundColor: roles(theme).background }}
        >
          <ScreenHeader
            theme={theme}
            page={page}
            onLimits={onLimits}
            hosts={hosts}
            hasMachines={hasMachines}
            summary={usage.usage?.summary}
            filter={filter}
            timeZone={timeZone}
            onFilterChange={setFilter}
            onOpenPrices={openPrices}
          >
            <View style={row(compactHeader ? GAP.inline : GAP.related, { flexShrink: 0 })}>
              {compactHeader ? (
                period
              ) : (
                <View style={{ minWidth: PERIOD_MIN_WIDTH, alignItems: "flex-end", flexShrink: 0 }}>
                  {period}
                </View>
              )}
              <Tabs<UsageTab>
                theme={theme}
                label="Usage metric"
                options={TAB_OPTIONS}
                value={tab}
                onChange={setTab}
              />
              {/* Both buttons keep their place on every tab. */}
              <View style={row(0, { flexShrink: 0 })}>
                {hasMachines ? null : (
                  <IconButton
                    theme={theme}
                    variant="header"
                    icon="Tag"
                    label="Custom model prices"
                    onPress={onLimits ? undefined : openPrices}
                  />
                )}
                <IconButton
                  theme={theme}
                  variant="header"
                  icon="RefreshCw"
                  label="Refresh usage"
                  busy={refreshing}
                  busyLabel="Refreshing usage"
                  onPress={onLimits && limits.unavailable ? undefined : refresh}
                />
              </View>
            </View>
          </ScreenHeader>
          <ScrollView
            ref={scroll}
            style={[
              { flex: 1 },
              Platform.OS === "web"
                ? ({ scrollbarGutter: "stable" } as unknown as ViewStyle)
                : null,
            ]}
            contentContainerStyle={{ alignItems: "center" }}
          >
            <View
              style={{
                width: "100%",
                maxWidth: PAGE_MAX_WIDTH,
                ...page.padding,
                paddingBottom: space(12),
              }}
            >
              <View
                accessibilityLiveRegion="polite"
                style={caption ? { gap: GAP.inline, marginBottom: space(4) } : undefined}
              >
                {(caption || []).map((line, index) => (
                  <Text key={`${index}:${line}`} style={textStyles(theme).label}>
                    {line}
                  </Text>
                ))}
              </View>
              {nothing !== undefined ? (
                <View style={{ ...PAGE_STATE, padding: space(4) }}>
                  <Text style={textStyles(theme).muted}>{nothing}</Text>
                </View>
              ) : content ? (
                <View style={{ gap: GAP.section }}>
                  {error ? <ErrorBanner theme={theme} message={error.message} /> : null}
                  {content}
                </View>
              ) : (
                <LoadingState theme={theme} label="Loading usage…" />
              )}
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
    </RedactionProvider>
  );
}
