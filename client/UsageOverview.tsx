// Ported from T3 Code (MIT, Copyright (c) 2026 T3 Tools Inc.):
// apps/web/src/components/usage/UsagePage.tsx (UsageOverview).
import type { PluginTheme } from "@getpaseo/plugin";
import { Icon } from "@getpaseo/plugin/client/ui";
import { type ReactNode, useEffect, useState } from "react";
import { Platform, Pressable, ScrollView, Text, View, type TextStyle } from "react-native";
import type { UsageResolution } from "../shared/usage.js";
import {
  breakdownPeriods,
  costTypeSegments,
  metricValue,
  modelKey,
  rankProviders,
  tokenTypeSegments,
  type ModelTotals,
  type UsageMetric,
  type UsageOverview as Overview,
} from "./aggregate.js";
import type { ProjectRow } from "./breakdown.js";
import { BreakdownDonut, type DonutNoun } from "./BreakdownDonut.js";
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
import { Pager } from "./Pager.js";
import {
  type BreakdownPaging,
  type PageSize,
  paginate,
  periodPageSizes,
  resolvePageSize,
} from "./pagination.js";
import { ProjectDialog } from "./ProjectDialog.js";
import { type Comparison, overviewChange, rowChange } from "./comparison.js";
import { PROVIDER_LABELS, ProviderMark, providerColors } from "./providers.js";
import {
  BREAKDOWN_ROWS_MAX_HEIGHT,
  CHART_COLUMN_WIDTH,
  DONUT_COLUMN_WIDTH,
  DONUT_ROW_SIDE_BY_SIDE_MIN_WIDTH,
  LIST_SCROLLBAR_GUTTER,
  overviewLayout,
  pageIsCompact,
  PROVIDER_LIST_MAX_HEIGHT,
  SPACIOUS_CHART_COLUMN_WIDTH,
  SPACIOUS_DONUT_COLUMN_WIDTH,
} from "./responsive.js";
import { UsageChart } from "./UsageChart.js";
import { ICON, RADIUS, space, TABULAR, TEXT, WEIGHT } from "./scale.js";
import type { ScreenFilter } from "./screenFilter.js";
import { glassStyle } from "./glass.js";
import { drawsSvgImages } from "./platform.js";
import { ShareBar } from "./ShareBar.js";
import { ChangeNote, HoverRow, Section, Segmented, textStyles } from "./ui.js";
import type { BreakdownView, ChartStyle } from "./usagePreferences.js";
import { aggregateWeekdays, type WeekdaySummary } from "./weekday.js";
import { bucketIdForKey, bucketItemKeys } from "./timeBuckets.js";
import { TimeBarChart, type TimeBarRow, weekdayBarColor } from "./TimeBarChart.js";
import type { UsageRange } from "./window.js";

interface OverviewProps {
  readonly theme: PluginTheme;
  readonly compact: boolean;
  readonly overview: Overview;
  readonly projects: readonly ProjectRow[];
  readonly machines: readonly { readonly serverId: string; readonly label: string }[];
  readonly metric: UsageMetric;
  readonly resolution: UsageResolution;
  readonly range: UsageRange;
  readonly filter: ScreenFilter;
  readonly pageSize: PageSize;
  readonly onPageSizeChange: (pageSize: PageSize) => void;
  readonly breakdown: BreakdownView;
  readonly onBreakdownChange: (breakdown: BreakdownView) => void;
  readonly chartStyle?: ChartStyle;
  readonly onChartStyleChange?: (style: ChartStyle) => void;
  readonly dayparts?: DaypartBoundaries;
  readonly onDaypartsChange?: (dayparts: DaypartBoundaries) => void;
  readonly notices: readonly string[];
  /** Opens the custom price editor, with `model` filled in when given. */
  readonly onSetPrice?: (model?: string) => void;
  /** The window before under the same filter; absent until every machine has answered for it. */
  readonly comparison?: Comparison;
  /** Why there is no comparison: a machine keeps too little history. Shown where the change goes. */
  readonly historyNote?: string;
  readonly onOpenHistory?: () => void;
  /** A model's own figures, for its dialog. */
  readonly modelUsage: (model: ModelTotals) => Overview;
  /** A project's own figures, for its dialog. */
  readonly projectUsage: (projectKey: string) => Overview;
}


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

function Headline({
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
    <View style={{ gap: 4 }}>
      <Text
        style={{
          color: theme.colors.foreground,
          ...TEXT["4xl"],
          fontWeight: WEIGHT.semibold,
          fontVariant: TABULAR,
        }}
      >
        {metric === "cost" ? formatUsd(overview.costUsd) : formatTokens(overview.totalTokens)}
      </Text>
      <HeadlineChange
        theme={theme}
        overview={overview}
        metric={metric}
        comparison={comparison}
        historyNote={historyNote}
        onOpenHistory={onOpenHistory}
      />
      <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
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
}

/** T3's tooltip-style popover on the API estimate: it opens on hover or press, above the icon. */
function UnpricedInfo({ theme, share }: { readonly theme: PluginTheme; readonly share: number }) {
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
        <Icon name="Info" size={ICON["3"]} color={theme.colors.foregroundMuted} />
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
              ...glassStyle(theme.colors.surface0, Platform.OS === "web"),
              borderRadius: RADIUS.md,
              borderWidth: 1,
              borderColor: theme.colors.border,
              paddingHorizontal: space(2),
              paddingVertical: space(1),
            }}
          >
            <Text style={{ color: theme.colors.foreground, ...TEXT.xs }}>
              {`API estimate excludes ${formatPercent(share)} unpriced records.`}
            </Text>
          </View>
        </View>
      ) : null}
    </View>
  );
}

function ProviderRows({
  theme,
  overview,
  metric,
  comparison,
}: Pick<OverviewProps, "theme" | "overview" | "metric" | "comparison">) {
  const text = textStyles(theme);
  const colors = providerColors(theme);
  return (
    <ScrollView style={{ maxHeight: PROVIDER_LIST_MAX_HEIGHT }}>
      <View style={{ gap: 20, paddingRight: LIST_SCROLLBAR_GUTTER }}>
        {rankProviders(overview.providers, metric).map((entry) => (
          <View key={entry.provider} style={{ gap: 4 }}>
            <View
              style={{
                flexDirection: "row",
                alignItems: "center",
                justifyContent: "space-between",
                gap: 16,
              }}
            >
              <View style={{ flexDirection: "row", alignItems: "center", gap: 8, flexShrink: 1 }}>
                <View
                  style={{
                    width: 8,
                    height: 8,
                    borderRadius: 4,
                    backgroundColor: colors[entry.provider],
                  }}
                />
                <ProviderMark provider={entry.provider} size={16} theme={theme} />
                <Text numberOfLines={1} style={[text.body, { flexShrink: 1 }]}>
                  {PROVIDER_LABELS[entry.provider]}
                  <Text
                    style={{
                      color: theme.colors.foregroundMuted,
                      ...TEXT["2xs"],
                      fontVariant: TABULAR,
                    }}
                  >
                    {entry.sessions === null ? "" : `  ${sessionsLabel(entry.sessions)}`}
                  </Text>
                </Text>
              </View>
              <Text style={[text.body, { fontWeight: "500", fontVariant: TABULAR }]}>
                {formatMetric(metric, metricValue(entry, metric))}
              </Text>
            </View>
            <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 8 }}>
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
      </View>
    </ScrollView>
  );
}

function Totals({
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
  const metrics: readonly [string, (figures: Overview) => number, (value: number) => string][] = [
    ["Processed tokens", (figures) => figures.totalTokens, formatTokens],
    ["Cached input", (figures) => figures.cachedInputTokens, formatTokens],
    ["Uncached input", (figures) => figures.uncachedInputTokens, formatTokens],
    ["Output", (figures) => figures.outputTokens, formatTokens],
    ["Cache savings", (figures) => figures.cacheSavingsUsd, formatUsd],
  ];
  return (
    <Section theme={theme} title="Totals">
      <View style={{ flexDirection: "row", flexWrap: "wrap", rowGap: 16, paddingVertical: 4 }}>
        {metrics.map(([label, figure, format]) => (
          <View
            key={label}
            style={{
              width: columns === 2 ? "50%" : "20%",
              minWidth: 0,
              paddingRight: spacious ? 24 : 16,
              gap: 2,
            }}
          >
            <Text style={text.label}>{label}</Text>
            <Text style={text.figure}>{format(figure(overview))}</Text>
            <ChangeNote theme={theme} change={overviewChange(comparison, overview, figure)} />
          </View>
        ))}
      </View>
    </Section>
  );
}

const PERIOD_COLUMNS_WIDE = { firstMin: 120, cost: 104, tokens: 80, provider: 104 } as const;
const PERIOD_COLUMNS_TIGHT = { firstMin: 88, cost: 76, tokens: 64, provider: 76 } as const;
const PERIOD_TABLE_WIDE_MIN_WIDTH = 560;

function headerCell(
  theme: PluginTheme,
  width: number | undefined,
  align: "left" | "right",
): TextStyle {
  return { ...textStyles(theme).label, width, textAlign: align, paddingVertical: 8 };
}

function PeriodTable({
  theme,
  overview,
  resolution,
  range,
  paging,
  highlightedKeys,
  onHoverKeyChange,
  rowsMaxHeight,
}: Pick<OverviewProps, "theme" | "overview" | "resolution" | "range"> & {
  readonly paging: BreakdownPaging;
  readonly highlightedKeys: ReadonlySet<string>;
  readonly onHoverKeyChange: (key: string, hovered: boolean) => void;
  readonly rowsMaxHeight?: number;
}) {
  const [tableWidth, setTableWidth] = useState(0);
  const cols =
    tableWidth > 0 && tableWidth < PERIOD_TABLE_WIDE_MIN_WIDTH
      ? PERIOD_COLUMNS_TIGHT
      : PERIOD_COLUMNS_WIDE;
  const text = textStyles(theme);
  const rows = breakdownPeriods(overview.periods);
  const pageOptions = periodPageSizes(range);
  const effectivePageSize = resolvePageSize(paging.pageSize, pageOptions);
  const slice = paginate(rows, paging.page, effectivePageSize);
  const windowPeriods = overview.periods.map((entry) => entry.period);
  const providers = overview.providers.map((entry) => entry.provider);
  const cell = (width: number, color = theme.colors.foregroundMuted): TextStyle => ({
    ...text.body,
    width,
    textAlign: "right",
    color,
    fontVariant: TABULAR,
  });
  const firstColumn = { minWidth: cols.firstMin, flexGrow: 1 } as const;
  const gutter = rowsMaxHeight === undefined ? 0 : LIST_SCROLLBAR_GUTTER;
  const renderRow = (row: (typeof rows)[number]) => (
    <HoverRow
      key={row.period}
      theme={theme}
      highlighted={highlightedKeys.has(row.period)}
      onHoverChange={(hovered) => onHoverKeyChange(row.period, hovered)}
      style={{
        flexDirection: "row",
        paddingHorizontal: 8,
        paddingVertical: 8,
        borderBottomWidth: 1,
        borderBottomColor: theme.colors.border,
      }}
    >
      <Text style={[text.body, firstColumn]}>{formatPeriod(resolution, row.period, windowPeriods)}</Text>
      {providers.map((provider) => (
        <Text key={provider} style={cell(cols.provider)}>
          {formatUsd(row.byProvider[provider]?.costUsd ?? 0)}
        </Text>
      ))}
      <Text style={cell(cols.cost, theme.colors.foreground)}>{formatUsd(row.costUsd)}</Text>
      <Text style={cell(cols.tokens)}>{formatTokens(row.totalTokens)}</Text>
    </HoverRow>
  );
  return (
    <View onLayout={(event) => setTableWidth(Math.floor(event.nativeEvent.layout.width))}>
      <ScrollView horizontal contentContainerStyle={{ flexGrow: 1 }} style={{ flexGrow: 0 }}>
        <View style={{ flexGrow: 1 }}>
          <View
            style={{
              flexDirection: "row",
              borderBottomWidth: 1,
              borderBottomColor: theme.colors.border,
              paddingLeft: 8,
              paddingRight: 8 + gutter,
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
            <Text style={[text.muted, { textAlign: "center", paddingVertical: 24 }]}>
              No activity in this window.
            </Text>
          ) : rowsMaxHeight === undefined ? (
            slice.rows.map(renderRow)
          ) : (
            <ScrollView style={{ maxHeight: rowsMaxHeight }}>
              <View style={{ paddingRight: gutter }}>{slice.rows.map(renderRow)}</View>
            </ScrollView>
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
          onPageChange={paging.onPageChange}
          onPageSizeChange={paging.onPageSizeChange}
        />
      ) : null}
    </View>
  );
}

type CompactDisplay = "table" | "chart";

type ContentProps = OverviewProps & {
  readonly view: BreakdownView;
  readonly paging: BreakdownPaging;
  readonly highlightedKeys: ReadonlySet<string>;
  readonly onHoverKeyChange: (key: string, hovered: boolean) => void;
  readonly expandedProjects: ReadonlySet<string>;
  readonly onToggleProject: (key: string) => void;
  readonly onOpenModel: (key: string) => void;
  readonly onOpenProject: (key: string) => void;
  readonly rowsMaxHeight?: number;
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
        rowsMaxHeight={props.rowsMaxHeight}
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
      rowsMaxHeight={props.rowsMaxHeight}
    />
  );
}

type BreakdownVisual =
  | { readonly kind: "donut"; readonly noun: DonutNoun; readonly geometry: DonutGeometry }
  | { readonly kind: "daypart"; readonly summary: DaypartSummary }
  | { readonly kind: "weekday"; readonly summary: WeekdaySummary };

function breakdownVisual(view: BreakdownView, props: OverviewProps): BreakdownVisual {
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
  const { surface0: surfaceColor, foregroundMuted: mutedColor, accent: accentColor } =
    props.theme.colors;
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
  return visual.summary.rows.length > 0;
}

function visualHighlightedKeys(
  visual: BreakdownVisual,
  activeId: string | null,
): ReadonlySet<string> {
  if (visual.kind !== "donut") return bucketItemKeys(visual.summary.rows, activeId);
  return activeItemKeys(visual.geometry, activeId);
}

function renderBreakdownChart({
  visual,
  props,
  activeId,
  onActiveChange,
  onClearActive,
  onSelectModel,
  onSelectProject,
}: {
  readonly visual: BreakdownVisual;
  readonly props: OverviewProps;
  readonly activeId: string | null;
  readonly onActiveChange: (id: string | null) => void;
  readonly onClearActive: (id: string) => void;
  readonly onSelectModel: (key: string) => void;
  readonly onSelectProject: (key: string) => void;
}): ReactNode {
  if (!visualHasData(visual)) return null;
  if (visual.kind === "weekday") {
    const rows: readonly TimeBarRow[] = visual.summary.rows.map((row) => ({
      id: row.id,
      label: row.label,
      fullLabel: row.fullLabel,
      value: row.value,
      share: row.share,
      ratio: row.ratio,
      barColor: weekdayBarColor(props.theme, row.extremum),
      extremum: row.extremum,
    }));
    return (
      <TimeBarChart
        theme={props.theme}
        metric={props.metric}
        title="By day of week"
        listLabel="Day of week share breakdown"
        total={visual.summary.total}
        rows={rows}
        layout="inline"
        compact={props.compact}
        activeId={bucketIdForKey(visual.summary.rows, activeId)}
        onActiveChange={onActiveChange}
        onClearActive={onClearActive}
      />
    );
  }
  if (visual.kind === "daypart") {
    const rows: readonly TimeBarRow[] = visual.summary.rows.map((row) => ({
      id: row.id,
      label: row.label,
      sublabel: row.shortRange,
      fullLabel: `${row.label} ${row.shortRange}`,
      value: row.value,
      share: row.share,
      ratio: row.ratio,
      barColor: row.color,
      extremum: row.extremum,
    }));
    const footer = props.onDaypartsChange ? (
      <DaypartEditor
        theme={props.theme}
        boundaries={props.dayparts ?? DEFAULT_DAYPARTS}
        onChange={props.onDaypartsChange}
      />
    ) : null;
    return (
      <TimeBarChart
        theme={props.theme}
        metric={props.metric}
        title="By time of day"
        listLabel="Time of day share breakdown"
        total={visual.summary.total}
        rows={rows}
        layout="stacked"
        compact={props.compact}
        activeId={bucketIdForKey(visual.summary.rows, activeId)}
        onActiveChange={onActiveChange}
        onClearActive={onClearActive}
        footer={footer}
      />
    );
  }
  const onSelectItem = visual.noun === "model" ? onSelectModel : onSelectProject;
  return (
    <BreakdownDonut
      theme={props.theme}
      metric={props.metric}
      geometry={visual.geometry}
      noun={visual.noun}
      compact={props.compact}
      activeId={sliceIdForKey(visual.geometry, activeId)}
      onActiveChange={onActiveChange}
      onClearActive={onClearActive}
      onSelectItem={onSelectItem}
    />
  );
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
      metric={props.metric}
      resolution={props.resolution}
      chartStyle={props.chartStyle}
      multiHost={props.machines.length > 1}
      onClose={onClose}
    />
  );
}

function BreakdownAside({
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
  return (
    <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
      {compact && hasDonut ? (
        <Segmented
          theme={theme}
          label="Breakdown display"
          value={compactDisplay}
          onChange={onCompactDisplayChange}
          options={[
            { value: "table", label: "Table" },
            { value: "chart", label: "Chart" },
          ]}
        />
      ) : null}
      <Segmented
        theme={theme}
        label="Usage breakdown"
        value={view}
        onChange={onViewChange}
        options={[
          { value: "model", label: "Model" },
          { value: "project", label: "Project" },
          { value: "time", label: resolution === "hour" ? "Hour" : "Day" },
        ]}
      />
    </View>
  );
}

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
  donutChart,
  chart,
  table,
}: {
  readonly compact: boolean;
  readonly sideBySide: boolean;
  readonly spacious: boolean;
  readonly compactDisplay: CompactDisplay;
  /** Donut charts need a wide column so the legend beside the ring can show full model names. */
  readonly donutChart: boolean;
  readonly chart: ReactNode;
  readonly table: ReactNode;
}) {
  const [width, setWidth] = useState(0);
  if (compact) return chart && compactDisplay === "chart" ? chart : table;
  const enoughForDonutRow =
    width === 0 || width >= DONUT_ROW_SIDE_BY_SIDE_MIN_WIDTH;
  const rowLayout =
    chart !== null && sideBySide && (!donutChart || enoughForDonutRow);
  const chartWidth = donutChart
    ? spacious
      ? SPACIOUS_DONUT_COLUMN_WIDTH
      : DONUT_COLUMN_WIDTH
    : spacious
      ? SPACIOUS_CHART_COLUMN_WIDTH
      : CHART_COLUMN_WIDTH;
  const chartStyle = rowLayout
    ? ({ width: chartWidth, flexShrink: 0, paddingTop: 4 } as const)
    : ({ width: "100%" } as const);
  return (
    <View
      onLayout={(event) => setWidth(Math.floor(event.nativeEvent.layout.width))}
      style={{
        flexDirection: rowLayout ? "row" : "column",
        alignItems: rowLayout ? "flex-start" : "stretch",
        gap: chart ? (spacious ? 32 : 24) : 0,
      }}
    >
      {chart ? (
        <View key="breakdown-chart" style={chartStyle}>
          {chart}
        </View>
      ) : null}
      <View key="breakdown-table" style={{ flex: rowLayout ? 1 : undefined, minWidth: 0 }}>
        {table}
      </View>
    </View>
  );
}

function Breakdown({
  sideBySide,
  spacious,
  dialogCompact,
  ...props
}: OverviewProps & {
  readonly sideBySide: boolean;
  readonly spacious: boolean;
  readonly dialogCompact: boolean;
}) {
  const view = props.breakdown;
  const [compactDisplay, setCompactDisplay] = useState<CompactDisplay>("table");
  const [activeId, setActiveId] = useState<string | null>(null);
  const [page, setPage] = useState(1);
  const [expandedProjects, setExpandedProjects] = useState<ReadonlySet<string>>(() => new Set());
  const [modelKey, setModelKey] = useState<string | null>(null);
  const [projectKey, setProjectKey] = useState<string | null>(null);
  const filterKey = JSON.stringify(props.filter);
  const daypartKey = JSON.stringify(props.dayparts ?? DEFAULT_DAYPARTS);
  useEffect(() => {
    setPage(1);
  }, [view, props.pageSize, props.range, filterKey]);
  useEffect(() => {
    setActiveId(null);
  }, [view, compactDisplay, props.metric, props.pageSize, props.range, filterKey, daypartKey]);
  const toggleProject = (key: string) => setExpandedProjects((current) => toggleKey(current, key));
  const handleHoverKeyChange = (key: string, hovered: boolean) =>
    setActiveId((current) => (hovered ? key : current === key ? null : current));
  const paging: BreakdownPaging = {
    page,
    pageSize: props.pageSize,
    onPageChange: setPage,
    onPageSizeChange: (next) => {
      setPage(1);
      props.onPageSizeChange(next);
    },
  };
  const visual = breakdownVisual(view, props);
  const hasChart = visualHasData(visual);
  const clearActive = (id: string) => setActiveId((current) => (current === id ? null : current));
  const table = (
    <BreakdownTableView
      {...props}
      view={view}
      paging={paging}
      highlightedKeys={visualHighlightedKeys(visual, activeId)}
      onHoverKeyChange={handleHoverKeyChange}
      expandedProjects={expandedProjects}
      onToggleProject={toggleProject}
      onOpenModel={setModelKey}
      onOpenProject={setProjectKey}
      rowsMaxHeight={sideBySide ? BREAKDOWN_ROWS_MAX_HEIGHT : undefined}
    />
  );
  const chart = renderBreakdownChart({
    visual,
    props,
    activeId,
    onActiveChange: setActiveId,
    onClearActive: clearActive,
    onSelectModel: setModelKey,
    onSelectProject: setProjectKey,
  });

  return (
    <Section
      theme={props.theme}
      title="Breakdown"
      gap={12}
      aside={
        <BreakdownAside
          theme={props.theme}
          compact={props.compact}
          hasDonut={hasChart}
          resolution={props.resolution}
          view={view}
          compactDisplay={compactDisplay}
          onViewChange={(next) => {
            props.onBreakdownChange(next);
            setPage(1);
          }}
          onCompactDisplayChange={setCompactDisplay}
        />
      }
    >
      <BreakdownBody
        compact={props.compact}
        sideBySide={sideBySide}
        spacious={spacious}
        compactDisplay={compactDisplay}
        donutChart={visual.kind === "donut"}
        chart={chart}
        table={table}
      />
      <OpenModel
        {...props}
        compact={dialogCompact}
        modelKey={modelKey}
        onClose={() => setModelKey(null)}
      />
      <OpenProject
        {...props}
        compact={dialogCompact}
        projectKey={projectKey}
        onClose={() => setProjectKey(null)}
      />
    </Section>
  );
}

export function UsageOverview(props: OverviewProps) {
  const { theme, compact, overview, metric, resolution } = props;
  const [contentWidth, setContentWidth] = useState(0);
  const layout = overviewLayout(contentWidth, compact);
  const dialogCompact = pageIsCompact(contentWidth, compact);
  const text = textStyles(theme);
  const chartTitle = `${resolution === "hour" ? "Hourly" : "Daily"} ${metric === "tokens" ? "processed tokens" : "cost"}`;
  return (
    <View
      onLayout={(event) => setContentWidth(Math.floor(event.nativeEvent.layout.width))}
      style={{ gap: layout.spacious ? 32 : 24 }}
    >
      {props.notices.map((notice) => (
        <Text key={notice} style={text.muted}>
          {notice}
        </Text>
      ))}
      <View
        style={{
          flexDirection: layout.heroSideBySide ? "row" : "column",
          gap: layout.spacious ? 36 : 24,
        }}
      >
        <View
          style={{
            width: layout.heroSideBySide ? (layout.spacious ? 320 : 288) : "100%",
            gap: 20,
          }}
        >
          <Headline {...props} />
          <ProviderRows {...props} />
        </View>
        <View style={{ flex: layout.heroSideBySide ? 1 : undefined, minWidth: 0, gap: 12 }}>
          <View
            style={{
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 8,
            }}
          >
            <Text accessibilityRole="header" style={text.sectionTitle}>
              {chartTitle}
            </Text>
            {drawsSvgImages && props.onChartStyleChange ? (
              <Segmented
                theme={theme}
                label="Chart style"
                value={props.chartStyle ?? "line"}
                onChange={props.onChartStyleChange}
                options={[
                  { value: "line", label: "Line" },
                  { value: "bar", label: "Bar" },
                ]}
              />
            ) : null}
          </View>
          <UsageChart
            theme={theme}
            periods={overview.periods}
            providers={overview.providers.map((entry) => entry.provider)}
            metric={metric}
            resolution={resolution}
            chartStyle={props.chartStyle}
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
        <View
          style={{
            width: layout.shareBarFullWidth ? "100%" : "50%",
            paddingRight: layout.shareBarFullWidth ? 0 : layout.spacious ? 32 : 24,
          }}
        >
          {metric === "tokens" ? (
            <ShareBar
              theme={theme}
              title="Tokens by type"
              segments={tokenTypeSegments(overview)}
              format={formatTokens}
            />
          ) : (
            <ShareBar
              theme={theme}
              title="Cost by type"
              segments={costTypeSegments(overview.categoryCost, overview.unsplitCostUsd)}
              format={formatUsd}
            />
          )}
        </View>
      ) : null}
      <Breakdown
        {...props}
        sideBySide={layout.breakdownSideBySide}
        spacious={layout.spacious}
        dialogCompact={dialogCompact}
      />
    </View>
  );
}
