// Ported from T3 Code (MIT, Copyright (c) 2026 T3 Tools Inc.):
// apps/web/src/components/usage/UsagePage.tsx (UsageOverview).
import type { PluginTheme } from "@getpaseo/plugin";
import { Icon } from "@getpaseo/plugin/client/ui";
import { memo, type ReactNode, useCallback, useEffect, useMemo, useState } from "react";
import {
  ActivityIndicator,
  type LayoutChangeEvent,
  Platform,
  Pressable,
  ScrollView,
  Text,
  View,
  type TextStyle,
} from "react-native";
import type { UsageResolution } from "../shared/usage.js";
import {
  breakdownPeriods,
  costTypeSegments,
  hasSpeedCost,
  metricValue,
  modelKey,
  rankProviders,
  tokenTypeSegments,
  type ModelTotals,
  type UsageMetric,
  type UsageOverview as Overview,
} from "./aggregate.js";
import {
  type ActivityKindFilter,
  type ActivitySortBy,
  type ActivitySummary,
  EMPTY_ACTIVITY_SUMMARY,
} from "./activity.js";
import { ActivityBreakdownTable, ActivityKindSummary } from "./ActivityBreakdown.js";
import type { BreakdownView, ProjectRow } from "./breakdown.js";
import { BreakdownDonut, type DonutNoun } from "./BreakdownDonut.js";
import { BreakdownLayout, useBreakdownWidth } from "./breakdownLayout.js";
import { ModelBreakdownTable, ProjectTable } from "./BreakdownTables.js";
import { DaypartEditor } from "./DaypartEditor.js";
import {
  type DaypartBoundaries,
  type DaypartSummary,
  DEFAULT_DAYPARTS,
  summarizeDayparts,
} from "./dayparts.js";
import {
  activeItemKeys,
  type DonutGeometry,
  modelDonutGeometry,
  projectDonutGeometry,
  sliceIdForKey,
} from "./donut.js";
import {
  formatCount,
  formatMetric,
  formatPercent,
  formatPeriod,
  formatTokenCount,
  formatTokens,
  formatUsd,
} from "./format.js";
import { ModelDialog } from "./ModelDialog.js";
import { PageSizeControl, Pager } from "./Pager.js";
import {
  type BreakdownPaging,
  PAGE_SIZES,
  type PageSize,
  paginate,
  periodPageSizes,
  resolvePageSize,
} from "./pagination.js";
import { ProjectDialog } from "./ProjectDialog.js";
import type { ProjectAgentRow } from "./figures.js";
import { type Comparison, overviewChange, rowChange } from "./comparison.js";
import { PROVIDER_LABELS, ProviderMark, providerColors } from "./providers.js";
import { overviewLayout, pageIsCompact } from "./responsive.js";
import { UsageChart } from "./UsageChart.js";
import type { ChartStyle } from "./chart.js";
import { GAP, ICON, RADIUS, roles, space, TABULAR, TEXT, WEIGHT } from "./scale.js";
import type { ScreenFilter } from "./screenFilter.js";
import { glassStyle } from "./glass.js";
import { drawsSvgImages } from "./platform.js";
import { cacheSavingsText } from "./modelDetails.js";
import { ShareBar } from "./ShareBar.js";
import { SpeedCostBar } from "./UsageDialogSections.js";
import { ChangeNote, HoverRow, Section, Segmented, textStyles, useMeasuredWidth } from "./ui.js";
import { aggregateWeekdays, type WeekdaySummary } from "./weekday.js";
import { bucketIdForKey, bucketItemKeys } from "./timeBuckets.js";
import { TimeBarChart, type TimeBarRow, weekdayBarColor } from "./TimeBarChart.js";
import { rangeKey, type UsageRange } from "./window.js";

interface OverviewProps {
  readonly theme: PluginTheme;
  readonly compact: boolean;
  readonly overview: Overview;
  readonly projects: readonly ProjectRow[];
  readonly activity?: ActivitySummary;
  readonly machines: readonly { readonly serverId: string; readonly label: string }[];
  readonly metric: UsageMetric;
  readonly resolution: UsageResolution;
  readonly range: UsageRange;
  readonly filter: ScreenFilter;
  readonly pageSize: PageSize;
  readonly onPageSizeChange: (pageSize: PageSize) => void;
  readonly breakdown: BreakdownView;
  readonly onBreakdownChange: (breakdown: BreakdownView) => void;
  readonly breakdownPage?: number;
  readonly onBreakdownPageChange?: (page: number) => void;
  readonly breakdownMinHeights?: Readonly<Record<string, number>>;
  readonly onBreakdownHeightChange?: (key: string, height: number) => void;
  readonly chartStyle?: ChartStyle;
  readonly onChartStyleChange?: (style: ChartStyle) => void;
  /** True when refreshed figures for a newly selected range are still loading. */
  readonly pending?: boolean;
  readonly dayparts?: DaypartBoundaries;
  readonly onDaypartsChange?: (dayparts: DaypartBoundaries) => void;
  readonly notices: readonly string[];
  /** Opens the custom price editor, with `model` filled in when given. */
  readonly onSetPrice?: (model?: string) => void;
  /** The window before under the same filter; absent until every machine has answered for it. */
  readonly comparison?: Comparison;
  /** What a machine that keeps too little history leaves out. Shown where the change goes. */
  readonly historyNote?: string;
  readonly onOpenHistory?: () => void;
  /** A model's own figures, for its dialog. */
  readonly modelUsage: (model: ModelTotals) => Overview;
  /** A project's own figures, for its dialog. */
  readonly projectUsage: (projectKey: string) => Overview;
  /** Per-agent rows inside a project, for its dialog. */
  readonly projectAgents?: (projectKey: string) => readonly ProjectAgentRow[];
  /** Optional navigation callback when the user clicks an agent row in `ProjectDialog`. */
  readonly onOpenAgent?: (agentId: string) => void;
}


const EMPTY_KEYS: ReadonlySet<string> = new Set();
const COMPACT_DISPLAY_OPTIONS = [
  { value: "table", label: "Table" },
  { value: "chart", label: "Chart" },
] as const;
const CHART_STYLE_OPTIONS = [
  { value: "line", label: "Line" },
  { value: "bar", label: "Bar" },
] as const;

const sessionsLabel = (count: number | null) =>
  count === null ? "" : `${formatCount(count)} ${count === 1 ? "session" : "sessions"}`;

/** The change from the window before, or why there is none to show. */
function HeadlineChange({
  theme,
  overview,
  metric,
  comparison,
  historyNote,
  onOpenHistory,
}: Pick<
  OverviewProps,
  "theme" | "overview" | "metric" | "comparison" | "historyNote" | "onOpenHistory"
>) {
  if (historyNote && onOpenHistory) {
    return (
      <Pressable accessibilityRole="link" hitSlop={6} onPress={onOpenHistory}>
        <Text style={[textStyles(theme).label, { textDecorationLine: "underline" }]}>
          {historyNote}
        </Text>
      </Pressable>
    );
  }
  return (
    <ChangeNote
      theme={theme}
      long
      change={overviewChange(comparison, overview, (figures) => metricValue(figures, metric))}
    />
  );
}

const Headline = memo(function Headline({
  theme,
  overview,
  metric,
  comparison,
  historyNote,
  onOpenHistory,
}: Pick<
  OverviewProps,
  "theme" | "overview" | "metric" | "comparison" | "historyNote" | "onOpenHistory"
>) {
  const text = textStyles(theme);
  const unpricedShare = overview.records > 0 ? overview.unpricedRecords / overview.records : 0;
  return (
    <View style={{ gap: GAP.inline }}>
      <Text
        style={{
          color: roles(theme).foreground,
          ...TEXT["4xl"],
          fontWeight: WEIGHT.semibold,
          fontVariant: TABULAR,
        }}
      >
        {metric === "cost" ? formatUsd(overview.costUsd) : formatTokens(overview.totalTokens)}
      </Text>
      <View style={{ minHeight: TEXT.xs.lineHeight, justifyContent: "center" }}>
        <HeadlineChange
          theme={theme}
          overview={overview}
          metric={metric}
          comparison={comparison}
          historyNote={historyNote}
          onOpenHistory={onOpenHistory}
        />
      </View>
      <View style={{ flexDirection: "row", alignItems: "center", gap: GAP.inline }}>
        <Text style={text.label}>
          {[sessionsLabel(overview.sessions), metric === "cost" ? "API estimate" : ""]
            .filter(Boolean)
            .join(" · ")}
        </Text>
        {metric === "cost" && unpricedShare > 0 ? (
          <UnpricedInfo theme={theme} share={unpricedShare} />
        ) : null}
      </View>
    </View>
  );
});

/** T3's tooltip-style popover on the API estimate: it opens on hover or press, above the icon. */
function UnpricedInfo({ theme, share }: { readonly theme: PluginTheme; readonly share: number }) {
  const role = roles(theme);
  const [hovered, setHovered] = useState(false);
  const [pressed, setPressed] = useState(false);
  return (
    <View>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Unpriced usage details"
        hitSlop={8}
        onPress={() => setPressed((value) => !value)}
        onHoverIn={() => setHovered(true)}
        onHoverOut={() => setHovered(false)}
      >
        <Icon name="Info" size={ICON["3"]} color={role.muted} />
      </Pressable>
      {hovered || pressed ? (
        <View
          pointerEvents="none"
          style={{
            position: "absolute",
            bottom: ICON["3"] + space(1),
            left: -160,
            right: -160,
            alignItems: "center",
            zIndex: 30,
          }}
        >
          <View
            style={{
              ...glassStyle(role.background, Platform.OS === "web"),
              borderRadius: RADIUS.md,
              borderWidth: 1,
              borderColor: role.border,
              paddingHorizontal: space(2),
              paddingVertical: space(1),
            }}
          >
            <Text style={{ color: role.foreground, ...TEXT.xs }}>
              {`API estimate excludes ${formatPercent(share)} unpriced records.`}
            </Text>
          </View>
        </View>
      ) : null}
    </View>
  );
}

const ProviderRows = memo(function ProviderRows({
  theme,
  overview,
  metric,
  comparison,
}: Pick<OverviewProps, "theme" | "overview" | "metric" | "comparison">) {
  const text = textStyles(theme);
  const colors = useMemo(() => providerColors(theme), [theme]);
  const ranked = useMemo(
    () => rankProviders(overview.providers, metric),
    [overview.providers, metric],
  );
  return (
    <>
      {ranked.map((entry) => (
        <View key={entry.provider} style={{ gap: GAP.inline }}>
          <View
            style={{
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "space-between",
              gap: GAP.section,
            }}
          >
            <View style={{ flexDirection: "row", alignItems: "center", gap: GAP.related, flexShrink: 1 }}>
              <View
                style={{
                  width: 8,
                  height: 8,
                  borderRadius: RADIUS.sm,
                  backgroundColor: colors[entry.provider],
                }}
              />
              <ProviderMark provider={entry.provider} size={ICON["4"]} theme={theme} />
              <Text numberOfLines={1} style={[text.body, { flexShrink: 1 }]}>
                {PROVIDER_LABELS[entry.provider]}
                <Text
                  style={{
                    color: roles(theme).muted,
                    ...TEXT["2xs"],
                    fontVariant: TABULAR,
                  }}
                >
                  {entry.sessions === null ? "" : `  ${sessionsLabel(entry.sessions)}`}
                </Text>
              </Text>
            </View>
            <Text style={[text.body, { fontWeight: WEIGHT.medium, fontVariant: TABULAR }]}>
              {formatMetric(metric, metricValue(entry, metric))}
            </Text>
          </View>
          <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: GAP.related }}>
            <Text style={text.label}>
              {metric === "cost"
                ? `${formatPercent(entry.costShare)} of cost · ${formatTokenCount(entry.totalTokens)}`
                : `${formatPercent(entry.tokenShare)} of tokens · ${formatUsd(entry.costUsd)}`}
            </Text>
            <ChangeNote
              theme={theme}
              change={rowChange(comparison, "providers", entry.provider, entry, metric)}
            />
          </View>
        </View>
      ))}
    </>
  );
});

interface TotalMetric {
  readonly figure: (figures: Overview) => number;
  readonly text: (figures: Overview) => string;
  /** False when the figure is unknown, so no change against the earlier span is shown. */
  readonly known?: (figures: Overview) => boolean;
}

const Totals = memo(function Totals({
  theme,
  columns,
  spacious,
  overview,
  comparison,
}: Pick<OverviewProps, "theme" | "overview" | "comparison"> & {
  readonly columns: 2 | 5;
  readonly spacious: boolean;
}) {
  const text = textStyles(theme);
  const tokens = (figure: (figures: Overview) => number): TotalMetric => ({
    figure,
    text: (figures) => formatTokens(figure(figures)),
  });
  const metrics: readonly (readonly [string, TotalMetric])[] = [
    ["Processed tokens", tokens((figures) => figures.totalTokens)],
    ["Cached input", tokens((figures) => figures.cachedInputTokens)],
    ["Uncached input", tokens((figures) => figures.uncachedInputTokens)],
    ["Output", tokens((figures) => figures.outputTokens)],
    [
      "Cache savings",
      {
        figure: (figures) => figures.cacheSavingsUsd,
        text: cacheSavingsText,
        known: (figures) => figures.cacheSavingsStatus !== "unavailable",
      },
    ],
  ];
  return (
    <Section theme={theme} title="Totals">
      <View style={{ flexDirection: "row", flexWrap: "wrap", rowGap: GAP.section, paddingVertical: space(1) }}>
        {metrics.map(([label, { figure, text: figureText, known = () => true }]) => (
          <View
            key={label}
            style={{
              width: columns === 2 ? "50%" : "20%",
              minWidth: 0,
              paddingRight: spacious ? space(6) : space(4),
              gap: GAP.inline,
            }}
          >
            <Text style={text.label}>{label}</Text>
            <Text style={text.figure}>{figureText(overview)}</Text>
            <View style={{ minHeight: TEXT.xs.lineHeight, justifyContent: "center" }}>
              <ChangeNote
                theme={theme}
                change={
                  known(overview) && (comparison === undefined || known(comparison.overview))
                    ? overviewChange(comparison, overview, figure)
                    : null
                }
              />
            </View>
          </View>
        ))}
      </View>
    </Section>
  );
});

const PERIOD_COLUMNS_WIDE = { firstMin: 120, cost: 104, tokens: 80, provider: 104 } as const;
const PERIOD_COLUMNS_TIGHT = { firstMin: 88, cost: 76, tokens: 64, provider: 76 } as const;
const PERIOD_TABLE_WIDE_MIN_WIDTH = 560;

function headerCell(
  theme: PluginTheme,
  width: number | undefined,
  align: "left" | "right",
): TextStyle {
  return { ...textStyles(theme).label, width, textAlign: align, paddingVertical: space(2) };
}

const PeriodRow = memo(function PeriodRow({
  theme,
  row,
  resolution,
  windowPeriods,
  providers,
  cols,
  highlighted,
  onHoverKeyChange,
}: {
  readonly theme: PluginTheme;
  readonly row: ReturnType<typeof breakdownPeriods>[number];
  readonly resolution: UsageResolution;
  readonly windowPeriods: readonly string[];
  readonly providers: readonly Overview["providers"][number]["provider"][];
  readonly cols: typeof PERIOD_COLUMNS_WIDE | typeof PERIOD_COLUMNS_TIGHT;
  readonly highlighted: boolean;
  readonly onHoverKeyChange: (key: string, hovered: boolean) => void;
}) {
  const role = roles(theme);
  const text = textStyles(theme);
  const handleHoverChange = useCallback(
    (hovered: boolean) => onHoverKeyChange(row.period, hovered),
    [onHoverKeyChange, row.period],
  );
  const cell = (width: number, color = role.muted): TextStyle => ({
    ...text.body,
    width,
    textAlign: "right",
    color,
    fontVariant: TABULAR,
  });
  const firstColumn = { minWidth: cols.firstMin, flexGrow: 1 } as const;
  return (
    <HoverRow
      theme={theme}
      highlighted={highlighted}
      onHoverChange={handleHoverChange}
      style={{
        flexDirection: "row",
        paddingHorizontal: space(2),
        paddingVertical: space(2),
        borderBottomWidth: 1,
        borderBottomColor: role.border,
      }}
    >
      <Text style={[text.body, firstColumn]}>
        {formatPeriod(resolution, row.period, windowPeriods)}
      </Text>
      {providers.map((provider) => (
        <Text key={provider} style={cell(cols.provider)}>
          {formatUsd(row.byProvider[provider]?.costUsd ?? 0)}
        </Text>
      ))}
      <Text style={cell(cols.cost, role.foreground)}>{formatUsd(row.costUsd)}</Text>
      <Text style={cell(cols.tokens)}>{formatTokens(row.totalTokens)}</Text>
    </HoverRow>
  );
});

const PeriodTable = memo(function PeriodTable({
  theme,
  overview,
  resolution,
  paging,
  highlightedKeys,
  onHoverKeyChange,
}: Pick<OverviewProps, "theme" | "overview" | "resolution"> & {
  readonly paging: BreakdownPaging;
  readonly highlightedKeys: ReadonlySet<string>;
  readonly onHoverKeyChange: (key: string, hovered: boolean) => void;
}) {
  const [tableWidth, onTableLayout, tableRef] = useBreakdownWidth("period");
  const cols =
    tableWidth > 0 && tableWidth < PERIOD_TABLE_WIDE_MIN_WIDTH
      ? PERIOD_COLUMNS_TIGHT
      : PERIOD_COLUMNS_WIDE;
  const text = textStyles(theme);
  const rows = useMemo(() => breakdownPeriods(overview.periods), [overview.periods]);
  const pageOptions = periodPageSizes(overview.periods.length);
  const effectivePageSize = resolvePageSize(paging.pageSize, pageOptions);
  const slice = useMemo(
    () => paginate(rows, paging.page, effectivePageSize),
    [rows, paging.page, effectivePageSize],
  );
  const windowPeriods = useMemo(
    () => overview.periods.map((entry) => entry.period),
    [overview.periods],
  );
  const providers = useMemo(
    () => overview.providers.map((entry) => entry.provider),
    [overview.providers],
  );
  const firstColumn = { minWidth: cols.firstMin, flexGrow: 1 } as const;
  return (
    <View ref={tableRef} onLayout={onTableLayout} style={{ flexGrow: 1 }}>
      <ScrollView horizontal contentContainerStyle={{ flexGrow: 1 }} style={{ flexGrow: 0 }}>
        <View style={{ flexGrow: 1 }}>
          <View
            style={{
              flexDirection: "row",
              borderBottomWidth: 1,
              borderBottomColor: roles(theme).border,
              paddingHorizontal: space(2),
            }}
          >
            <Text style={{ ...headerCell(theme, undefined, "left"), ...firstColumn }}>
              {resolution === "hour" ? "Hour" : "Day"}
            </Text>
            {providers.map((provider) => (
              <Text
                key={provider}
                numberOfLines={1}
                style={headerCell(theme, cols.provider, "right")}
              >
                {PROVIDER_LABELS[provider]}
              </Text>
            ))}
            <Text style={headerCell(theme, cols.cost, "right")}>Total</Text>
            <Text style={headerCell(theme, cols.tokens, "right")}>Tokens</Text>
          </View>
          {rows.length === 0 ? (
            <Text style={[text.muted, { textAlign: "center", paddingVertical: space(6) }]}>
              No activity in this window.
            </Text>
          ) : (
            slice.rows.map((row) => (
              <PeriodRow
                key={row.period}
                theme={theme}
                row={row}
                resolution={resolution}
                windowPeriods={windowPeriods}
                providers={providers}
                cols={cols}
                highlighted={highlightedKeys.has(row.period)}
                onHoverKeyChange={onHoverKeyChange}
              />
            ))
          )}
        </View>
      </ScrollView>
      {pageOptions !== null ? (
        <Pager
          theme={theme}
          page={paging.page}
          slice={slice}
          pageSize={effectivePageSize}
          options={pageOptions}
          showPageSize={!paging.hidePageSize}
          onPageChange={paging.onPageChange}
          onPageSizeChange={paging.onPageSizeChange}
        />
      ) : null}
    </View>
  );
});

type CompactDisplay = "table" | "chart";

const DONUT_COLUMN_WIDTH = 248;
const SPACIOUS_DONUT_COLUMN_WIDTH = 276;
const MAX_STABLE_BREAKDOWN_HEIGHT = 1600;
type ContentProps = OverviewProps & {
  readonly view: BreakdownView;
  readonly paging: BreakdownPaging;
  readonly highlightedKeys: ReadonlySet<string>;
  readonly onHoverKeyChange: (key: string, hovered: boolean) => void;
  readonly expandedProjects: ReadonlySet<string>;
  readonly onToggleProject: (key: string) => void;
  readonly onOpenModel: (key: string) => void;
  readonly onOpenProject: (key: string) => void;
  readonly activityKind: ActivityKindFilter;
  readonly onActivityKindChange: (kind: ActivityKindFilter) => void;
  readonly activitySortBy: ActivitySortBy;
  readonly onActivitySortByChange: (sortBy: ActivitySortBy) => void;
};

function BreakdownTableView({ view, ...props }: ContentProps) {
  if (view === "model") {
    return (
      <ModelBreakdownTable
        theme={props.theme}
        compact={props.compact}
        metric={props.metric}
        models={props.overview.models}
        comparison={props.comparison}
        paging={props.paging}
        highlightedKeys={props.highlightedKeys}
        onHoverKeyChange={props.onHoverKeyChange}
        onOpenModel={props.onOpenModel}
      />
    );
  }
  if (view === "activity") {
    return (
      <ActivityBreakdownTable
        theme={props.theme}
        compact={props.compact}
        summary={props.activity ?? EMPTY_ACTIVITY_SUMMARY}
        kindFilter={props.activityKind}
        onKindFilterChange={props.onActivityKindChange}
        sortBy={props.activitySortBy}
        onSortByChange={props.onActivitySortByChange}
        paging={props.paging}
        modelFiltered={props.filter.models.length > 0}
      />
    );
  }
  if (view === "time") return <PeriodTable {...props} />;
  return (
    <ProjectTable
      theme={props.theme}
      compact={props.compact}
      metric={props.metric}
      projects={props.projects}
      machines={props.machines}
      comparison={props.comparison}
      paging={props.paging}
      highlightedKeys={props.highlightedKeys}
      onHoverKeyChange={props.onHoverKeyChange}
      expandedProjects={props.expandedProjects}
      onToggleProject={props.onToggleProject}
      onOpenProject={props.onOpenProject}
    />
  );
}

type BreakdownVisual =
  | { readonly kind: "donut"; readonly noun: DonutNoun; readonly geometry: DonutGeometry }
  | { readonly kind: "daypart"; readonly summary: DaypartSummary }
  | { readonly kind: "weekday"; readonly summary: WeekdaySummary }
  | { readonly kind: "activity"; readonly summary: ActivitySummary };

function breakdownVisual(view: BreakdownView, props: OverviewProps): BreakdownVisual {
  if (view === "activity") {
    return { kind: "activity", summary: props.activity ?? EMPTY_ACTIVITY_SUMMARY };
  }
  if (view === "time") {
    if (props.resolution === "day") {
      return {
        kind: "weekday",
        summary: aggregateWeekdays(props.overview.periods, props.metric),
      };
    }
    return {
      kind: "daypart",
      summary: summarizeDayparts(
        props.overview.periods,
        props.dayparts ?? DEFAULT_DAYPARTS,
        props.metric,
      ),
    };
  }
  const { background: surfaceColor, muted: mutedColor, accent: accentColor } = roles(props.theme);
  if (view === "model") {
    return {
      kind: "donut",
      noun: "model",
      geometry: modelDonutGeometry({
        models: props.overview.models,
        metric: props.metric,
        providerColors: providerColors(props.theme),
        surfaceColor,
        mutedColor,
      }),
    };
  }
  return {
    kind: "donut",
    noun: "project",
    geometry: projectDonutGeometry({
      projects: props.projects,
      metric: props.metric,
      accentColor,
      surfaceColor,
      mutedColor,
    }),
  };
}

function visualHasData(visual: BreakdownVisual): boolean {
  if (visual.kind === "donut") return visual.geometry.slices.length > 0;
  if (visual.kind === "activity") return visual.summary.totalCalls > 0;
  return visual.summary.rows.length > 0;
}

function visualHighlightedKeys(
  visual: BreakdownVisual,
  activeId: string | null,
): ReadonlySet<string> {
  if (visual.kind === "activity") return EMPTY_KEYS;
  if (visual.kind !== "donut") return bucketItemKeys(visual.summary.rows, activeId);
  return activeItemKeys(visual.geometry, activeId);
}

/** T3's `UsageModelDialogHost`: the dialog closes when its model leaves the window. */
function OpenModel({
  modelKey: openKey,
  onClose,
  ...props
}: OverviewProps & { readonly modelKey: string | null; readonly onClose: () => void }) {
  const { overview, onSetPrice } = props;
  const model = overview.models.find((entry) => modelKey(entry) === openKey);
  if (!model) return null;
  return (
    <ModelDialog
      {...props}
      model={model}
      usage={props.modelUsage(model)}
      onSetPrice={
        onSetPrice &&
        (() => {
          onClose();
          onSetPrice(model.model);
        })
      }
      onClose={onClose}
    />
  );
}

function OpenProject({
  projectKey,
  onClose,
  ...props
}: OverviewProps & { readonly projectKey: string | null; readonly onClose: () => void }) {
  const project = props.projects.find((entry) => entry.key === projectKey);
  if (!project) return null;
  return (
    <ProjectDialog
      theme={props.theme}
      compact={props.compact}
      project={project}
      usage={props.projectUsage(project.key)}
      agents={props.projectAgents?.(project.key)}
      metric={props.metric}
      resolution={props.resolution}
      chartStyle={props.chartStyle}
      multiHost={props.machines.length > 1}
      onOpenAgent={props.onOpenAgent}
      onClose={onClose}
    />
  );
}

const BreakdownAside = memo(function BreakdownAside({
  theme,
  compact,
  hasDonut,
  resolution,
  view,
  compactDisplay,
  onViewChange,
  onCompactDisplayChange,
}: {
  readonly theme: PluginTheme;
  readonly compact: boolean;
  readonly hasDonut: boolean;
  readonly resolution: UsageResolution;
  readonly view: BreakdownView;
  readonly compactDisplay: CompactDisplay;
  readonly onViewChange: (view: BreakdownView) => void;
  readonly onCompactDisplayChange: (display: CompactDisplay) => void;
}) {
  const viewOptions = useMemo(
    () =>
      [
        { value: "model", label: "Model" },
        { value: "project", label: "Project" },
        { value: "activity", label: "Activity" },
        { value: "time", label: resolution === "hour" ? "Hour" : "Day", minWidth: 48 },
      ] as const,
    [resolution],
  );
  return (
    <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: GAP.related }}>
      {compact && hasDonut ? (
        <Segmented
          theme={theme}
          label="Breakdown display"
          value={compactDisplay}
          onChange={onCompactDisplayChange}
          options={COMPACT_DISPLAY_OPTIONS}
        />
      ) : null}
      <Segmented
        theme={theme}
        label="Usage breakdown"
        value={view}
        onChange={onViewChange}
        options={viewOptions}
      />
    </View>
  );
});

function toggleKey(current: ReadonlySet<string>, key: string): ReadonlySet<string> {
  const next = new Set(current);
  if (!next.delete(key)) next.add(key);
  return next;
}

function BreakdownBody({
  compact,
  sideBySide,
  spacious,
  compactDisplay,
  minHeight,
  onContentLayout,
  chart,
  table,
}: {
  readonly compact: boolean;
  readonly sideBySide: boolean;
  readonly spacious: boolean;
  readonly compactDisplay: CompactDisplay;
  readonly minHeight: number;
  readonly onContentLayout: (event: LayoutChangeEvent) => void;
  readonly chart: ReactNode;
  readonly table: ReactNode;
}) {
  const rowLayout = !compact && chart !== null && sideBySide;
  const layout = compact ? "compact" : !rowLayout ? "stack" : spacious ? "spacious" : "side";
  const content = (() => {
    if (compact) return chart && compactDisplay === "chart" ? chart : table;
    const chartStyle = rowLayout
      ? ({
          width: spacious ? SPACIOUS_DONUT_COLUMN_WIDTH : DONUT_COLUMN_WIDTH,
          flexShrink: 0,
          alignSelf: "flex-start",
          paddingTop: space(1),
        } as const)
      : ({ width: "100%" } as const);
    return (
      <View
        style={{
          flexGrow: 1,
          flexDirection: rowLayout ? "row" : "column",
          alignItems: "stretch",
          gap: chart ? (spacious ? GAP.spacious : GAP.panel) : 0,
        }}
      >
        {chart ? (
          <View key="breakdown-chart" style={chartStyle}>
            {chart}
          </View>
        ) : null}
        <View
          key="breakdown-table"
          style={{ flex: rowLayout ? 1 : undefined, flexGrow: 1, minWidth: 0 }}
        >
          {table}
        </View>
      </View>
    );
  })();

  return (
    <View style={minHeight > 0 ? { minHeight, flexGrow: 1 } : { flexGrow: 1 }}>
      <View onLayout={onContentLayout} style={{ flexGrow: 1 }}>
        <BreakdownLayout.Provider value={layout}>{content}</BreakdownLayout.Provider>
      </View>
    </View>
  );
}

const Breakdown = memo(function Breakdown({
  sideBySide,
  spacious,
  contentWidth,
  dialogCompact,
  ...props
}: OverviewProps & {
  readonly sideBySide: boolean;
  readonly spacious: boolean;
  readonly contentWidth: number;
  readonly dialogCompact: boolean;
}) {
  const view = props.breakdown;
  const [compactDisplay, setCompactDisplay] = useState<CompactDisplay>("table");
  const [activeId, setActiveId] = useState<string | null>(null);
  const [localPage, setLocalPage] = useState(1);
  const page = props.breakdownPage ?? localPage;
  const setPage = props.onBreakdownPageChange ?? setLocalPage;
  const [expandedProjects, setExpandedProjects] = useState<ReadonlySet<string>>(() => new Set());
  const [modelKey, setModelKey] = useState<string | null>(null);
  const [projectKey, setProjectKey] = useState<string | null>(null);
  const [activityKind, setActivityKind] = useState<ActivityKindFilter>("all");
  const [activitySortBy, setActivitySortBy] = useState<ActivitySortBy>("calls");
  const [localHeights, setLocalHeights] = useState<Readonly<Record<string, number>>>({});
  const widthBucket = contentWidth > 0 ? Math.floor(contentWidth / 64) * 64 : 0;
  const heightKey = `${props.compact ? "compact" : sideBySide ? "side" : "stack"}:${widthBucket}:${props.pageSize}`;
  const minBodyHeight = (props.breakdownMinHeights ?? localHeights)[heightKey] ?? 0;
  const filterKey = JSON.stringify(props.filter);
  const daypartKey = JSON.stringify(props.dayparts ?? DEFAULT_DAYPARTS);
  const shownRange = rangeKey(props.range);
  useEffect(() => {
    setActiveId(null);
  }, [view, compactDisplay, props.metric, props.pageSize, shownRange, filterKey, daypartKey]);
  const { onBreakdownHeightChange, onPageSizeChange, onBreakdownChange } = props;
  const handleBodyLayout = useCallback(
    (event: LayoutChangeEvent) => {
      const measured = Math.min(
        MAX_STABLE_BREAKDOWN_HEIGHT,
        Math.ceil(event.nativeEvent.layout.height),
      );
      if (measured <= 0 || measured <= minBodyHeight) return;
      if (onBreakdownHeightChange) {
        onBreakdownHeightChange(heightKey, measured);
        return;
      }
      setLocalHeights((current) => {
        const prev = current[heightKey] ?? 0;
        if (measured <= prev) return current;
        return { ...current, [heightKey]: measured };
      });
    },
    [heightKey, minBodyHeight, onBreakdownHeightChange],
  );
  const toggleProject = useCallback(
    (key: string) => setExpandedProjects((current) => toggleKey(current, key)),
    [],
  );
  const handleHoverKeyChange = useCallback(
    (key: string, hovered: boolean) =>
      setActiveId((current) => (hovered ? key : current === key ? null : current)),
    [],
  );
  const pageOptions =
    view === "time" ? periodPageSizes(props.overview.periods.length) : PAGE_SIZES;
  const handlePageSizeChange = useCallback(
    (next: PageSize) => {
      setPage(1);
      onPageSizeChange(next);
    },
    [setPage, onPageSizeChange],
  );
  const handleViewChange = useCallback(
    (next: BreakdownView) => {
      onBreakdownChange(next);
      setPage(1);
    },
    [onBreakdownChange, setPage],
  );
  const handleActivityKindChange = useCallback(
    (kind: ActivityKindFilter) => {
      setActivityKind(kind);
      setPage(1);
    },
    [setPage],
  );
  const handleActivitySortByChange = useCallback(
    (sortBy: ActivitySortBy) => {
      setActivitySortBy(sortBy);
      setPage(1);
    },
    [setPage],
  );
  const handleCloseModel = useCallback(() => setModelKey(null), []);
  const handleCloseProject = useCallback(() => setProjectKey(null), []);
  const paging = useMemo<BreakdownPaging>(
    () => ({
      page,
      pageSize: props.pageSize,
      hidePageSize: true,
      onPageChange: setPage,
      onPageSizeChange: handlePageSizeChange,
    }),
    [page, props.pageSize, setPage, handlePageSizeChange],
  );
  const visual = useMemo(
    () => breakdownVisual(view, props),
    [
      view,
      props.activity,
      props.resolution,
      props.overview.periods,
      props.overview.models,
      props.metric,
      props.dayparts,
      props.theme,
      props.projects,
    ],
  );
  const hasChart = visualHasData(visual);
  const clearActive = useCallback(
    (id: string) => setActiveId((current) => (current === id ? null : current)),
    [],
  );
  const highlightedKeys = useMemo(
    () => visualHighlightedKeys(visual, activeId),
    [visual, activeId],
  );
  const weekdayRows = useMemo<readonly TimeBarRow[] | null>(
    () =>
      visual.kind === "weekday"
        ? visual.summary.rows.map((row) => ({
            id: row.id,
            label: row.label,
            fullLabel: row.fullLabel,
            value: row.value,
            share: row.share,
            ratio: row.ratio,
            barColor: weekdayBarColor(props.theme, row.extremum),
            extremum: row.extremum,
          }))
        : null,
    [visual, props.theme],
  );
  const daypartRows = useMemo<readonly TimeBarRow[] | null>(
    () =>
      visual.kind === "daypart"
        ? visual.summary.rows.map((row) => ({
            id: row.id,
            label: row.label,
            sublabel: row.shortRange,
            fullLabel: `${row.label} ${row.shortRange}`,
            value: row.value,
            share: row.share,
            ratio: row.ratio,
            barColor: row.color,
            extremum: row.extremum,
          }))
        : null,
    [visual],
  );
  const daypartFooter = useMemo(
    () =>
      visual.kind === "daypart" && props.onDaypartsChange ? (
        <DaypartEditor
          theme={props.theme}
          boundaries={props.dayparts ?? DEFAULT_DAYPARTS}
          onChange={props.onDaypartsChange}
        />
      ) : null,
    [visual.kind, props.onDaypartsChange, props.theme, props.dayparts],
  );
  const table = (
    <BreakdownTableView
      {...props}
      view={view}
      paging={paging}
      highlightedKeys={highlightedKeys}
      onHoverKeyChange={handleHoverKeyChange}
      expandedProjects={expandedProjects}
      onToggleProject={toggleProject}
      onOpenModel={setModelKey}
      onOpenProject={setProjectKey}
      activityKind={activityKind}
      onActivityKindChange={handleActivityKindChange}
      activitySortBy={activitySortBy}
      onActivitySortByChange={handleActivitySortByChange}
    />
  );
  const chart = (() => {
    if (!hasChart) return null;
    if (visual.kind === "activity") {
      return (
        <ActivityKindSummary
          theme={props.theme}
          summary={visual.summary}
          activeKind={activityKind}
          onSelectKind={handleActivityKindChange}
          sortBy={activitySortBy}
        />
      );
    }
    if (visual.kind === "weekday" && weekdayRows) {
      return (
        <TimeBarChart
          theme={props.theme}
          metric={props.metric}
          title="By day of week"
          listLabel="Day of week share breakdown"
          total={visual.summary.total}
          rows={weekdayRows}
          layout="inline"
          compact={props.compact}
          activeId={bucketIdForKey(visual.summary.rows, activeId)}
          onActiveChange={setActiveId}
          onClearActive={clearActive}
        />
      );
    }
    if (visual.kind === "daypart" && daypartRows) {
      return (
        <TimeBarChart
          theme={props.theme}
          metric={props.metric}
          title="By time of day"
          listLabel="Time of day share breakdown"
          total={visual.summary.total}
          rows={daypartRows}
          layout="stacked"
          compact={props.compact}
          activeId={bucketIdForKey(visual.summary.rows, activeId)}
          onActiveChange={setActiveId}
          onClearActive={clearActive}
          footer={daypartFooter}
        />
      );
    }
    if (visual.kind !== "donut") return null;
    return (
      <BreakdownDonut
        theme={props.theme}
        metric={props.metric}
        geometry={visual.geometry}
        noun={visual.noun}
        compact={props.compact}
        activeId={sliceIdForKey(visual.geometry, activeId)}
        onActiveChange={setActiveId}
        onClearActive={clearActive}
        onSelectItem={visual.noun === "model" ? setModelKey : setProjectKey}
      />
    );
  })();

  return (
    <View style={{ gap: GAP.group }}>
      <View
        style={{
          flexDirection: "row",
          flexWrap: "wrap",
          alignItems: "center",
          justifyContent: "space-between",
          gap: GAP.group,
        }}
      >
        <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: GAP.group }}>
          <Text accessibilityRole="header" style={textStyles(props.theme).sectionTitle}>
            Breakdown
          </Text>
          {pageOptions !== null ? (
            <PageSizeControl
              theme={props.theme}
              pageSize={props.pageSize}
              options={pageOptions}
              onPageSizeChange={handlePageSizeChange}
            />
          ) : null}
        </View>
        <BreakdownAside
          theme={props.theme}
          compact={props.compact}
          hasDonut={hasChart}
          resolution={props.resolution}
          view={view}
          compactDisplay={compactDisplay}
          onViewChange={handleViewChange}
          onCompactDisplayChange={setCompactDisplay}
        />
      </View>
      <BreakdownBody
        compact={props.compact}
        sideBySide={sideBySide}
        spacious={spacious}
        compactDisplay={compactDisplay}
        minHeight={minBodyHeight}
        onContentLayout={handleBodyLayout}
        chart={chart}
        table={table}
      />
      <OpenModel
        {...props}
        compact={dialogCompact}
        modelKey={modelKey}
        onClose={handleCloseModel}
      />
      <OpenProject
        {...props}
        compact={dialogCompact}
        projectKey={projectKey}
        onClose={handleCloseProject}
      />
    </View>
  );
});

export const UsageOverview = memo(function UsageOverview(props: OverviewProps) {
  const { theme, compact, overview, metric, resolution } = props;
  const [contentWidth, onContentLayout, contentRef] = useMeasuredWidth("overview");
  const layout = overviewLayout(contentWidth, compact);
  const shareBarStyle = {
    width: layout.shareBarFullWidth ? "100%" : "50%",
    paddingRight: layout.shareBarFullWidth ? 0 : layout.spacious ? GAP.spacious : GAP.panel,
  } as const;
  const dialogCompact = pageIsCompact(contentWidth, compact);
  const text = textStyles(theme);
  const chartTitle = `${resolution === "hour" ? "Hourly" : "Daily"} ${metric === "tokens" ? "processed tokens" : "cost"}`;
  const chartProviders = useMemo(
    () => overview.providers.map((entry) => entry.provider),
    [overview.providers],
  );
  const shares = useMemo(
    () => ({
      cost: { segments: costTypeSegments(overview), format: formatUsd },
      tokens: { segments: tokenTypeSegments(overview), format: formatTokens },
    }),
    [overview],
  );
  return (
    <View
      ref={contentRef}
      onLayout={onContentLayout}
      style={{ gap: layout.spacious ? GAP.spacious : GAP.panel }}
    >
      <View
        style={{
          flexDirection: layout.heroSideBySide ? "row" : "column",
          gap: layout.spacious ? space(9) : GAP.panel,
        }}
      >
        <View
          style={{
            width: layout.heroSideBySide ? (layout.spacious ? 320 : 288) : "100%",
            gap: space(5),
          }}
        >
          <Headline
            theme={theme}
            overview={overview}
            metric={metric}
            comparison={props.comparison}
            historyNote={props.historyNote}
            onOpenHistory={props.onOpenHistory}
          />
          <ProviderRows
            theme={theme}
            overview={overview}
            metric={metric}
            comparison={props.comparison}
          />
        </View>
        <View style={{ flex: layout.heroSideBySide ? 1 : undefined, minWidth: 0, gap: GAP.group }}>
          <View
            style={{
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "space-between",
              gap: GAP.related,
            }}
          >
            <View
              style={{
                flexDirection: "row",
                alignItems: "center",
                gap: GAP.related,
                flexShrink: 1,
                minWidth: 0,
              }}
            >
              <Text
                accessibilityRole="header"
                numberOfLines={1}
                style={[text.sectionTitle, { flexShrink: 1 }]}
              >
                {chartTitle}
              </Text>
              {props.pending ? (
                <View
                  pointerEvents="none"
                  accessibilityLiveRegion="polite"
                  style={{ flexDirection: "row", alignItems: "center", gap: GAP.inline, flexShrink: 0 }}
                >
                  <ActivityIndicator size={ICON["3"]} color={roles(theme).muted} />
                  <Text style={text.label}>Updating…</Text>
                </View>
              ) : null}
            </View>
            {drawsSvgImages && props.onChartStyleChange ? (
              <Segmented
                theme={theme}
                label="Chart style"
                value={props.chartStyle ?? "line"}
                onChange={props.onChartStyleChange}
                options={CHART_STYLE_OPTIONS}
              />
            ) : null}
          </View>
          <UsageChart
            theme={theme}
            periods={overview.periods}
            providers={chartProviders}
            metric={metric}
            resolution={resolution}
            chartStyle={props.chartStyle}
            resetKey={rangeKey(props.range)}
          />
        </View>
      </View>
      <Totals
        theme={theme}
        columns={layout.totalsColumns}
        spacious={layout.spacious}
        overview={overview}
        comparison={props.comparison}
      />
      {overview.totalTokens > 0 ? (
        <View style={{ flexDirection: "row", flexWrap: "wrap", rowGap: GAP.spacious }}>
          <View style={shareBarStyle}>
            <ShareBar
              theme={theme}
              title={metric === "tokens" ? "Tokens by type" : "Cost by type"}
              {...shares[metric]}
              alternate={metric === "tokens" ? shares.cost : shares.tokens}
            />
          </View>
          {hasSpeedCost(overview.speedCost) ? (
            <View
              aria-hidden={metric === "tokens"}
              pointerEvents={metric === "tokens" ? "none" : "auto"}
              style={[shareBarStyle, metric === "tokens" && { opacity: 0 }]}
            >
              <SpeedCostBar theme={theme} cost={overview.speedCost} />
            </View>
          ) : null}
        </View>
      ) : null}
      <Breakdown
        {...props}
        sideBySide={layout.breakdownSideBySide}
        spacious={layout.spacious}
        contentWidth={contentWidth}
        dialogCompact={dialogCompact}
      />
      {props.notices.length > 0 ? (
        <View style={{ gap: GAP.inline }}>
          {props.notices.map((notice) => (
            <Text key={notice} style={text.muted}>
              {notice}
            </Text>
          ))}
        </View>
      ) : null}
    </View>
  );
});
