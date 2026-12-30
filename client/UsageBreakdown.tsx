import type { PluginTheme } from "@getpaseo/plugin";
import { memo, type ReactNode, useEffect, useMemo, useState } from "react";
import { Text, View } from "react-native";
import type { UsageResolution } from "../shared/usage.js";
import {
  type ActivityKindFilter,
  type ActivitySortBy,
  type ActivitySummary,
  EMPTY_ACTIVITY_SUMMARY,
} from "./activity.js";
import { ActivityBreakdownTable, ActivityKindSummary } from "./ActivityBreakdown.js";
import {
  modelKey,
  type ModelTotals,
  type UsageMetric,
  type UsageOverview as Overview,
} from "./aggregate.js";
import type { BreakdownView, ProjectRow } from "./breakdown.js";
import { BreakdownDonut, type BreakdownDonutProps } from "./BreakdownDonut.js";
import { BreakdownLayout, useBreakdownHeights } from "./breakdownLayout.js";
import { ModelBreakdownTable, PeriodTable, ProjectTable, useToggleSet } from "./BreakdownTables.js";
import { type ChartPart, type ChartStyle, partIdForKey, partKeys } from "./chart.js";
import type { Comparison } from "./comparison.js";
import { DaypartEditor } from "./DaypartEditor.js";
import { type DaypartBoundaries, DEFAULT_DAYPARTS, summarizeDayparts } from "./dayparts.js";
import { modelDonutGeometry, projectDonutGeometry } from "./donut.js";
import type { ProjectAgentRow } from "./figures.js";
import { ModelDialog } from "./ModelDialog.js";
import { PageSizeControl } from "./Pager.js";
import { PAGE_SIZES, type PageSize, periodPageSizes } from "./pagination.js";
import { ProjectDialog } from "./ProjectDialog.js";
import { providerColors } from "./providers.js";
import { overviewDimensions, overviewLayout, pageIsCompact } from "./responsive.js";
import { GAP, roles, space } from "./scale.js";
import type { ScreenFilter } from "./screenFilter.js";
import { row, spread } from "./style.js";
import { TimeBarChart, type TimeBarChartProps, weekdayBarColor } from "./TimeBarChart.js";
import { Segmented, textStyles } from "./ui.js";
import { aggregateWeekdays } from "./weekday.js";
import { rangeKey, type UsageRange } from "./window.js";

export interface BreakdownProps {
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
  readonly dayparts?: DaypartBoundaries;
  readonly onDaypartsChange?: (dayparts: DaypartBoundaries) => void;
  /** Opens the custom price editor, with `model` filled in when given. */
  readonly onSetPrice?: (model?: string) => void;
  /** The window before under the same filter; absent until every machine has answered for it. */
  readonly comparison?: Comparison;
  /** A model's own figures, for its dialog. */
  readonly modelUsage: (model: ModelTotals) => Overview;
  /** A project's own figures, for its dialog. */
  readonly projectUsage: (projectKey: string) => Overview;
  /** Per-agent rows inside a project, for its dialog. */
  readonly projectAgents?: (projectKey: string) => readonly ProjectAgentRow[];
  /** Optional navigation callback when the user clicks an agent row in `ProjectDialog`. */
  readonly onOpenAgent?: (agentId: string) => void;
}

const DISPLAY_OPTIONS = [
  { value: "table", label: "Table" },
  { value: "chart", label: "Chart" },
] as const;

const viewOptions = (time: string) =>
  [
    { value: "model", label: "Model" },
    { value: "project", label: "Project" },
    { value: "activity", label: "Activity" },
    { value: "time", label: time, minWidth: 48 },
  ] as const;

const VIEW_OPTIONS = { hour: viewOptions("Hour"), day: viewOptions("Day") };

/** Taller content does not hold its height once it is gone. */
const MAX_KEPT_HEIGHT = 1600;

/** What a chart gets from the screen, whichever it is. */
type ChartProps = Pick<
  BreakdownDonutProps,
  "theme" | "metric" | "compact" | "activeId" | "onActiveChange" | "onClearActive"
>;

interface BreakdownChart {
  readonly parts: readonly ChartPart[];
  readonly draw: (props: ChartProps) => ReactNode;
}

/** The chart of periods by day of the week or time of day; null when there is nothing to draw. */
function timeChart({
  theme,
  metric,
  resolution,
  overview: { periods },
  dayparts = DEFAULT_DAYPARTS,
  onDaypartsChange,
}: BreakdownProps): BreakdownChart | null {
  const chartOf = (
    buckets: readonly { readonly id: string; readonly periodKeys: readonly string[] }[],
    chart: Omit<TimeBarChartProps, keyof ChartProps>,
  ) =>
    buckets.length === 0
      ? null
      : {
          parts: buckets.map(({ id, periodKeys }) => ({ id, memberKeys: periodKeys })),
          draw: (props: ChartProps) => <TimeBarChart {...props} {...chart} />,
        };
  if (resolution === "day") {
    const { total, rows } = aggregateWeekdays(periods, metric);
    return chartOf(rows, {
      title: "By day of week",
      listLabel: "Day of week share breakdown",
      layout: "inline",
      total,
      rows: rows.map((bucket) => ({
        ...bucket,
        barColor: weekdayBarColor(theme, bucket.extremum),
      })),
    });
  }
  const { total, rows } = summarizeDayparts(periods, dayparts, metric);
  return chartOf(rows, {
    title: "By time of day",
    listLabel: "Time of day share breakdown",
    layout: "stacked",
    total,
    rows: rows.map((bucket) => ({
      ...bucket,
      sublabel: bucket.shortRange,
      fullLabel: `${bucket.label} ${bucket.shortRange}`,
      barColor: bucket.color,
    })),
    footer: onDaypartsChange && (
      <DaypartEditor theme={theme} boundaries={dayparts} onChange={onDaypartsChange} />
    ),
  });
}

/** The shares of the models or projects; null when there is nothing to draw. */
function donutChart(
  { theme, metric, overview, projects }: BreakdownProps,
  noun: "model" | "project",
  onSelectItem: (key: string) => void,
): BreakdownChart | null {
  const { background: surfaceColor, muted: mutedColor, accent: accentColor } = roles(theme);
  const shared = { metric, surfaceColor, mutedColor };
  const geometry =
    noun === "model"
      ? modelDonutGeometry({
          ...shared,
          models: overview.models,
          providerColors: providerColors(theme),
        })
      : projectDonutGeometry({ ...shared, projects, accentColor });
  if (geometry.slices.length === 0) return null;
  return {
    parts: geometry.slices,
    draw: (props) => (
      <BreakdownDonut {...props} geometry={geometry} noun={noun} onSelectItem={onSelectItem} />
    ),
  };
}

/** What used the tokens, as a table beside its chart, and the dialogs of its models and projects. */
export const UsageBreakdown = memo(function UsageBreakdown({
  contentWidth,
  ...props
}: BreakdownProps & { readonly contentWidth: number }) {
  const { theme, compact, overview, projects, machines, metric, resolution, filter } = props;
  const { breakdown: view, pageSize, dayparts, comparison, onBreakdownHeightChange } = props;
  const { onPageSizeChange, onBreakdownChange, onDaypartsChange, onSetPrice } = props;
  const activity = props.activity ?? EMPTY_ACTIVITY_SUMMARY;

  const [display, setDisplay] = useState<"table" | "chart">("table");
  const [localPage, setLocalPage] = useState(1);
  const page = props.breakdownPage ?? localPage;
  const setPage = props.onBreakdownPageChange ?? setLocalPage;
  const [kind, setKind] = useState<ActivityKindFilter>("all");
  const [sortBy, setSortBy] = useState<ActivitySortBy>("calls");
  const [expandedProjects, toggleProject] = useToggleSet();
  const [opened, setOpened] = useState<{ readonly of: BreakdownView; readonly key: string }>();
  /** The row or the part of the chart under the pointer. */
  const [activeId, setActiveId] = useState<string | null>(null);

  // Rows, menus and charts are memo components, so a moving pointer must not renew these.
  const actions = useMemo(() => {
    const clear = (id: string) => setActiveId((current) => (current === id ? null : current));
    const fromFirstPage =
      <Value,>(change: (value: Value) => void) =>
      (value: Value) => {
        change(value);
        setPage(1);
      };
    return {
      clear,
      hoverRow: (key: string, hovered: boolean) => (hovered ? setActiveId(key) : clear(key)),
      open: (key: string) => setOpened({ of: view, key }),
      close: () => setOpened(undefined),
      setView: fromFirstPage(onBreakdownChange),
      setPageSize: (size: PageSize) => {
        setPage(1);
        onPageSizeChange(size);
      },
      setKind: fromFirstPage(setKind),
      setSortBy: fromFirstPage(setSortBy),
    };
  }, [view, setPage, onBreakdownChange, onPageSizeChange]);

  const shown = JSON.stringify([
    [view, display, metric, pageSize, rangeKey(props.range)],
    filter,
    dayparts ?? DEFAULT_DAYPARTS,
  ]);
  useEffect(() => setActiveId(null), [shown]);

  const chart = useMemo((): BreakdownChart | null => {
    if (view === "time") return timeChart(props);
    if (view !== "activity") return donutChart(props, view, actions.open);
    if (activity.totalCalls === 0) return null;
    return {
      parts: [],
      draw: () => (
        <ActivityKindSummary
          theme={theme}
          summary={activity}
          activeKind={kind}
          onSelectKind={actions.setKind}
          sortBy={sortBy}
        />
      ),
    };
  }, [
    view,
    theme,
    metric,
    resolution,
    overview,
    projects,
    activity,
    dayparts,
    onDaypartsChange,
    kind,
    sortBy,
    actions,
  ]);
  const parts = chart?.parts ?? [];
  const highlightedKeys = useMemo(() => partKeys(parts, activeId), [chart, activeId]);

  const { breakdownSideBySide, spacious } = overviewLayout(contentWidth, compact);
  const dimensions = overviewDimensions(spacious);
  const beside = breakdownSideBySide && chart !== null;
  const layout = compact ? "compact" : !beside ? "stack" : spacious ? "spacious" : "side";
  // A compact page has room for one of the two.
  const only = compact && chart ? display : null;

  const [localHeights, recordHeight] = useBreakdownHeights();
  const place = compact ? "compact" : breakdownSideBySide ? "side" : "stack";
  const heightKey = `${place}:${Math.floor(contentWidth / 64) * 64}:${pageSize}`;
  const minHeight = (props.breakdownMinHeights ?? localHeights)[heightKey] ?? 0;

  const paging = {
    page,
    pageSize,
    hidePageSize: true,
    onPageChange: setPage,
    onPageSizeChange: actions.setPageSize,
  };
  const table = { theme, compact, metric, comparison, paging };
  const rows = { highlightedKeys, onHoverKeyChange: actions.hoverRow };
  const pageSizes = view === "time" ? periodPageSizes(overview.periods.length) : PAGE_SIZES;

  const model =
    opened?.of === "model"
      ? overview.models.find((entry) => modelKey(entry) === opened.key)
      : undefined;
  const project =
    opened?.of === "project" ? projects.find(({ key }) => key === opened.key) : undefined;
  const dialog = {
    theme,
    compact: pageIsCompact(contentWidth, compact),
    metric,
    resolution,
    chartStyle: props.chartStyle,
    onClose: actions.close,
  };

  return (
    <View style={{ gap: GAP.group }}>
      <View style={spread(GAP.group, { flexWrap: "wrap" })}>
        <View style={row(GAP.group, { flexWrap: "wrap" })}>
          <Text accessibilityRole="header" style={textStyles(theme).sectionTitle}>
            Breakdown
          </Text>
          {pageSizes ? (
            <PageSizeControl
              theme={theme}
              pageSize={pageSize}
              options={pageSizes}
              onPageSizeChange={actions.setPageSize}
            />
          ) : null}
        </View>
        <View style={row(GAP.related, { flexWrap: "wrap", maxWidth: "100%" })}>
          {only ? (
            <Segmented
              theme={theme}
              label="Breakdown display"
              value={only}
              onChange={setDisplay}
              options={DISPLAY_OPTIONS}
            />
          ) : null}
          <Segmented
            theme={theme}
            label="Usage breakdown"
            value={view}
            onChange={actions.setView}
            options={VIEW_OPTIONS[resolution]}
          />
        </View>
      </View>
      <View
        onLayout={({ nativeEvent }) => {
          const height = Math.min(MAX_KEPT_HEIGHT, Math.ceil(nativeEvent.layout.height));
          if (height > minHeight) (onBreakdownHeightChange ?? recordHeight)(heightKey, height);
        }}
        style={{
          minHeight,
          flexDirection: beside ? "row" : "column",
          gap: dimensions.gap,
        }}
      >
        <BreakdownLayout.Provider value={layout}>
          {chart && only !== "table" ? (
            <View
              style={
                beside && {
                  width: dimensions.donut,
                  alignSelf: "flex-start",
                  paddingTop: space(1),
                }
              }
            >
              {chart.draw({
                theme,
                metric,
                compact,
                activeId: partIdForKey(parts, activeId),
                onActiveChange: setActiveId,
                onClearActive: actions.clear,
              })}
            </View>
          ) : null}
          {only === "chart" ? null : (
            <View style={beside ? { flex: 1 } : { flexGrow: 1 }}>
              {view === "model" ? (
                <ModelBreakdownTable
                  {...table}
                  {...rows}
                  models={overview.models}
                  onOpenModel={actions.open}
                />
              ) : view === "project" ? (
                <ProjectTable
                  {...table}
                  {...rows}
                  projects={projects}
                  machines={machines}
                  expandedProjects={expandedProjects}
                  onToggleProject={toggleProject}
                  onOpenProject={actions.open}
                />
              ) : view === "activity" ? (
                <ActivityBreakdownTable
                  theme={theme}
                  compact={compact}
                  summary={activity}
                  kindFilter={kind}
                  onKindFilterChange={actions.setKind}
                  sortBy={sortBy}
                  onSortByChange={actions.setSortBy}
                  paging={paging}
                  modelFiltered={filter.models.length > 0}
                />
              ) : (
                <PeriodTable
                  {...rows}
                  theme={theme}
                  overview={overview}
                  resolution={resolution}
                  paging={paging}
                />
              )}
            </View>
          )}
        </BreakdownLayout.Provider>
      </View>
      {/* As in T3, a dialog closes when what it shows leaves the window. */}
      {model ? (
        <ModelDialog
          {...dialog}
          model={model}
          usage={props.modelUsage(model)}
          onSetPrice={
            onSetPrice &&
            (() => {
              actions.close();
              onSetPrice(model.model);
            })
          }
        />
      ) : null}
      {project ? (
        <ProjectDialog
          {...dialog}
          project={project}
          usage={props.projectUsage(project.key)}
          agents={props.projectAgents?.(project.key)}
          multiHost={machines.length > 1}
          onOpenAgent={props.onOpenAgent}
        />
      ) : null}
    </View>
  );
});
