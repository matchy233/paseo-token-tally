// Ported from T3 Code (MIT, Copyright (c) 2026 T3 Tools Inc.):
// apps/web/src/components/usage/UsageProviderChart.tsx (layout, axes, tooltip content).
import type { PluginTheme } from "@getpaseo/plugin";
import { memo, type ReactNode, useMemo } from "react";
import { Text, type TextStyle, View } from "react-native";
import type { UsageProvider, UsageResolution } from "../shared/usage.js";
import { metricValue, type PeriodTotals, type UsageMetric } from "./aggregate.js";
import {
  barGap,
  chartGeometry,
  type ChartSeries,
  type ChartStyle,
  chartSvgs,
  type ChartTick,
  isSparsePointCount,
  PLOT_TOP,
  pointBandRange,
  type SeriesValues,
  type StackedChart,
  type StackedColumn,
  stackedColumns,
} from "./chart.js";
import { formatMetric, formatPeriod } from "./format.js";
import { withAlpha } from "./glass.js";
import {
  ChartTooltip,
  Dot,
  PlotArea,
  SvgPlotLayer,
  TooltipRow,
  UprightLine,
  useChartPointer,
} from "./plot.js";
import { PROVIDER_LABELS, ProviderMark, providerColors } from "./providers.js";
import { GAP, ICON, RADIUS, roles, space, TEXT, WEIGHT } from "./scale.js";
import { COVER, figures, font } from "./style.js";
import { textStyles, useMeasuredWidth } from "./ui.js";

const PLOT_HEIGHT = 224;
const AXIS_WIDTH = 56;
const MIN_ALL_TICK_STEP = 48;
const UNMEASURED: Pick<StackedChart, "ticks" | "xs"> = { ticks: [], xs: [] };

export interface SeriesChartEntry extends SeriesValues {
  readonly label: string;
  /** Shown before the label in the tooltip; a dot in the series colour when left out. */
  readonly mark?: ReactNode;
}

interface ChartProps {
  readonly theme: PluginTheme;
  readonly periods: readonly string[];
  readonly series: readonly SeriesChartEntry[];
  readonly metric: UsageMetric;
  readonly resolution: UsageResolution;
  readonly chartStyle?: ChartStyle;
  readonly widthCacheKey?: string;
  readonly resetKey?: string | number;
}

const YAxis = memo(function YAxis({
  theme,
  metric,
  ticks,
}: Pick<ChartProps, "theme" | "metric"> & { readonly ticks: readonly ChartTick[] }) {
  return (
    <View
      aria-hidden
      style={{ position: "absolute", left: 0, width: AXIS_WIDTH, height: PLOT_HEIGHT }}
    >
      {ticks.length > 1
        ? ticks.map(({ value, y }) => (
            <Text
              key={value}
              numberOfLines={1}
              style={[textStyles(theme).axis, { position: "absolute", right: 0, top: y - 7 }]}
            >
              {value === 0 ? "0" : formatMetric(metric, value)}
            </Text>
          ))
        : null}
    </View>
  );
});

/** Every period where there is room for all of them, else the first, middle and last. */
const XAxis = memo(function XAxis({
  theme,
  periods,
  resolution,
  width,
  xs,
  line,
  active,
}: Pick<ChartProps, "theme" | "periods" | "resolution"> & {
  readonly width: number;
  readonly xs: readonly number[];
  readonly line: boolean;
  readonly active: number | null;
}) {
  const count = periods.length;
  const step = width / (line ? count - 1 : count);
  const every = count > 2 && isSparsePointCount(count) && step >= MIN_ALL_TICK_STEP;
  const shown = every ? periods : [periods[0], periods[Math.floor(count / 2)], periods[count - 1]];
  const placeOf = (index: number): TextStyle => {
    if (!every) return {};
    if (!line) return { flex: 1, textAlign: "center" };
    if (index === 0) return { position: "absolute", left: 0 };
    if (index === count - 1) return { position: "absolute", right: 0 };
    return {
      position: "absolute",
      left: xs[index]! - step / 2,
      width: step,
      textAlign: "center",
    };
  };
  return (
    <View
      aria-hidden
      style={{
        height: TEXT["3xs"].lineHeight,
        overflow: "hidden",
        flexDirection: "row",
        justifyContent: "space-between",
        gap: every ? 0 : GAP.related,
      }}
    >
      {shown.map((period, index) => (
        <Text
          key={index}
          numberOfLines={1}
          style={[
            textStyles(theme).axis,
            placeOf(index),
            every &&
              active === index && {
                color: roles(theme).foreground,
                fontWeight: WEIGHT.semibold,
              },
          ]}
        >
          {period === undefined ? "" : formatPeriod(resolution, period, periods).toUpperCase()}
        </Text>
      ))}
    </View>
  );
});

const StaticDots = memo(function StaticDots({
  xs,
  series,
  surface,
}: {
  readonly xs: readonly number[];
  readonly series: readonly ChartSeries[];
  readonly surface: string;
}) {
  return (
    <View pointerEvents="none" style={COVER}>
      {series
        .filter(({ total }) => total > 0)
        .flatMap(({ key, color, ys }) =>
          xs.map((x, index) => (
            <Dot
              key={`${key}-${index}`}
              testID="usage-chart-static-dot"
              at={{ x, y: ys[index] ?? PLOT_HEIGHT }}
              size={6}
              fill={surface}
              edge={color}
              border={1.5}
            />
          )),
        )}
    </View>
  );
});

const BarColumn = memo(function BarColumn({
  column,
  width,
  backdrop,
}: {
  readonly column: StackedColumn;
  readonly width: number;
  readonly backdrop: string;
}) {
  return (
    <View
      style={{
        flex: 1,
        justifyContent: "flex-end",
        backgroundColor: backdrop,
        borderRadius: 3,
      }}
    >
      <View
        style={{
          width,
          alignSelf: "center",
          height: `${column.height * 100}%`,
          flexDirection: "column-reverse",
          borderTopLeftRadius: RADIUS.xs,
          borderTopRightRadius: RADIUS.xs,
          overflow: "hidden",
        }}
      >
        {column.segments.map(({ key, share, color }) => (
          <View key={key} style={{ flex: share, backgroundColor: color }} />
        ))}
      </View>
    </View>
  );
});

const StackedBars = memo(function StackedBars({
  theme,
  width,
  chart: { ticks, columns },
  active,
}: {
  readonly theme: PluginTheme;
  readonly width: number;
  readonly chart: StackedChart;
  readonly active: number | null;
}) {
  const role = roles(theme);
  const barWidth = width / columns.length - barGap(width, columns.length);
  return (
    <>
      {ticks.map(({ value, y }) => (
        <View
          key={value}
          style={{
            position: "absolute",
            left: 0,
            width,
            top: y,
            height: 1,
            backgroundColor: role.border,
          }}
        />
      ))}
      <View style={{ ...COVER, right: undefined, width, top: PLOT_TOP, flexDirection: "row" }}>
        {columns.map((column, index) => (
          <BarColumn
            key={column.period}
            column={column}
            width={barWidth}
            backdrop={active === index ? withAlpha(role.foreground, 0.06) : "transparent"}
          />
        ))}
      </View>
    </>
  );
});

/** The guide line and a dot on every line that has values. */
const ActivePoints = memo(function ActivePoints({
  theme,
  x,
  index,
  series,
}: {
  readonly theme: PluginTheme;
  readonly x: number;
  readonly index: number;
  readonly series: readonly ChartSeries[];
}) {
  const role = roles(theme);
  return (
    <>
      <UprightLine x={x} top={PLOT_TOP} color={withAlpha(role.muted, 0.48)} />
      {series.map(({ key, color, total, ys }) =>
        total > 0 ? (
          <Dot
            key={key}
            testID="usage-chart-active-dot"
            at={{ x, y: ys[index] ?? PLOT_HEIGHT }}
            fill={color}
            edge={role.background}
            border={2}
          />
        ) : null,
      )}
    </>
  );
});

/** T3's tooltip content: each series' mark, name and value, then the total. */
const PeriodValues = memo(function PeriodValues({
  chart: { theme, periods, series, metric, resolution },
  index,
}: {
  readonly chart: ChartProps;
  readonly index: number;
}) {
  const role = roles(theme);
  const values = series.map((entry) => entry.values[index] ?? 0);
  const figure = (value: number) => (
    <Text style={figures(role.foreground, "xs")}>{formatMetric(metric, value)}</Text>
  );
  return (
    <>
      <Text style={font(role.muted, "xs", undefined, { marginBottom: space(1) })}>
        {formatPeriod(resolution, periods[index]!, periods)}
      </Text>
      {series.map(({ key, label, mark, color }, at) => (
        <TooltipRow
          key={key}
          theme={theme}
          mark={mark ?? <Dot fill={color} />}
          label={label}
          gap={GAP.group}
        >
          {figure(values[at]!)}
        </TooltipRow>
      ))}
      <TooltipRow
        theme={theme}
        label="Total"
        gap={GAP.group}
        style={{
          borderTopWidth: 1,
          borderTopColor: role.border,
          paddingTop: space(1),
          marginTop: space(1),
        }}
      >
        {figure(values.reduce((sum, value) => sum + value, 0))}
      </TooltipRow>
    </>
  );
});

/** Cost or tokens per period, one line or bar part per series. */
export const SeriesChart = memo(function SeriesChart(props: ChartProps) {
  const { theme, periods, series, metric, resolution } = props;
  const role = roles(theme);
  const line = props.chartStyle !== "bar";
  const [width, onLayout] = useMeasuredWidth(props.widthCacheKey ?? "usage-chart");
  const lines = useMemo(() => {
    if (!line || width <= 0) return null;
    const geometry = chartGeometry(periods, series, metric, width, PLOT_HEIGHT);
    return { ...geometry, svgs: chartSvgs(geometry, role.border) };
  }, [line, width, periods, series, metric, role.border]);
  const bars = useMemo(
    () => (line || width <= 0 ? null : stackedColumns(periods, series, metric, width, PLOT_HEIGHT)),
    [line, width, periods, series, metric],
  );
  const { ticks, xs } = lines ?? bars ?? UNMEASURED;
  const pointer = useChartPointer({
    width,
    count: periods.length,
    layout: line ? "points" : "slots",
    resetKey: [line, metric, resolution, periods.length, periods[0], props.resetKey].join(" "),
    onLayout,
  });
  const { shown } = pointer;
  const active = shown && shown.index < periods.length ? shown.index : null;
  const sparse = isSparsePointCount(periods.length);
  const band =
    line && sparse && active !== null ? pointBandRange(active, width, periods.length) : null;
  return (
    <View style={{ paddingLeft: AXIS_WIDTH + GAP.related, gap: GAP.inline }}>
      <YAxis theme={theme} metric={metric} ticks={ticks} />
      <PlotArea
        pointer={pointer}
        label="Usage chart. Point at or tap a day to see its values."
        style={{ height: PLOT_HEIGHT }}
        tooltip={
          shown && active !== null && width > 0 ? (
            <ChartTooltip
              theme={theme}
              pointer={shown}
              plot={{ width, height: PLOT_HEIGHT }}
              variant="usage"
            >
              <PeriodValues chart={props} index={active} />
            </ChartTooltip>
          ) : null
        }
      >
        {band ? (
          <View
            testID="usage-chart-active-band"
            pointerEvents="none"
            style={{
              position: "absolute",
              ...band,
              top: PLOT_TOP,
              bottom: 0,
              borderRadius: RADIUS.sm,
              backgroundColor: withAlpha(role.foreground, 0.045),
            }}
          />
        ) : null}
        {lines ? (
          <SvgPlotLayer
            width={width}
            height={PLOT_HEIGHT}
            svgs={lines.svgs}
            color={role.foreground}
          />
        ) : null}
        {lines && sparse ? (
          <StaticDots xs={xs} series={lines.series} surface={role.background} />
        ) : null}
        {bars ? <StackedBars theme={theme} width={width} chart={bars} active={active} /> : null}
        {lines && active !== null ? (
          <ActivePoints theme={theme} x={xs[active] ?? 0} index={active} series={lines.series} />
        ) : null}
      </PlotArea>
      <XAxis
        theme={theme}
        periods={periods}
        resolution={resolution}
        width={width}
        xs={xs}
        line={line}
        active={sparse ? active : null}
      />
    </View>
  );
});

/** The chart with one series per provider. */
export const UsageChart = memo(function UsageChart({
  periods,
  providers,
  ...chart
}: Omit<ChartProps, "periods" | "series"> & {
  readonly periods: readonly PeriodTotals[];
  readonly providers: readonly UsageProvider[];
}) {
  const { theme, metric } = chart;
  const keys = useMemo(() => periods.map(({ period }) => period), [periods]);
  const series = useMemo(() => {
    const colors = providerColors(theme);
    return providers.map((provider): SeriesChartEntry => ({
      key: provider,
      label: PROVIDER_LABELS[provider],
      color: colors[provider],
      mark: <ProviderMark provider={provider} size={ICON["3"]} theme={theme} />,
      values: periods.map(({ byProvider }) => {
        const amount = byProvider[provider];
        return amount === undefined ? 0 : metricValue(amount, metric);
      }),
    }));
  }, [periods, providers, metric, theme]);
  return <SeriesChart {...chart} periods={keys} series={series} />;
});
