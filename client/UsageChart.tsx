// Ported from T3 Code (MIT, Copyright (c) 2026 T3 Tools Inc.):
// apps/web/src/components/usage/UsageProviderChart.tsx (layout, axes, tooltip content).
import type { PluginTheme } from "@getpaseo/plugin";
import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Platform,
  Pressable,
  Text,
  View,
  type GestureResponderEvent,
  type LayoutChangeEvent,
  type PointerEvent,
} from "react-native";
import type { UsageProvider, UsageResolution } from "../shared/usage.js";
import { metricValue, type PeriodTotals, type UsageMetric } from "./aggregate.js";
import {
  chartCanvasSide,
  chartGeometry,
  chartSvg,
  isSparsePointCount,
  periodIndexAt,
  PLOT_TOP,
  pointBandRange,
  stackedColumns,
  tooltipPlacement,
  type ChartSeries,
  type ChartStyle,
  type StackedColumn,
} from "./chart.js";
import { formatMetric, formatPeriod } from "./format.js";
import { glassStyle, withAlpha } from "./glass.js";
import { drawsSvgImages } from "./platform.js";
import { boundingRectOf, pressOffset } from "./pointer.js";
import { PROVIDER_LABELS, ProviderMark, providerColors } from "./providers.js";
import { TABULAR, TEXT } from "./scale.js";
import { SvgIconLeaf } from "./SvgIconLeaf.js";
import { textStyles, useMeasuredWidth } from "./ui.js";

const PLOT_HEIGHT = 224;
const AXIS_WIDTH = 56;
const AXIS_GAP = 8;
const STATIC_DOT_SIZE = 6;
const STATIC_DOT_RADIUS = STATIC_DOT_SIZE / 2;
const ACTIVE_DOT_SIZE = 8;
const ACTIVE_DOT_RADIUS = ACTIVE_DOT_SIZE / 2;
const MIN_ALL_TICK_STEP = 48;

type SeriesPoints = Pick<ChartSeries, "provider" | "color" | "total" | "ys">;

interface ChartProps {
  readonly theme: PluginTheme;
  readonly periods: readonly PeriodTotals[];
  readonly providers: readonly UsageProvider[];
  readonly metric: UsageMetric;
  readonly resolution: UsageResolution;
  readonly chartStyle?: ChartStyle;
  readonly widthCacheKey?: string;
  readonly resetKey?: string | number;
}

interface Scale {
  readonly ticks: readonly { readonly value: number; readonly y: number }[];
}

const YAxis = memo(function YAxis({
  theme,
  metric,
  ticks,
}: Scale & { readonly theme: PluginTheme; readonly metric: UsageMetric }) {
  const axis = textStyles(theme).axis;
  return (
    <View aria-hidden style={{ width: AXIS_WIDTH, height: PLOT_HEIGHT }}>
      {ticks.length > 1
        ? ticks.map((tick) => (
            <Text
              key={tick.value}
              numberOfLines={1}
              style={[axis, { position: "absolute", right: 0, top: tick.y - 7 }]}
            >
              {tick.value === 0 ? "0" : formatMetric(metric, tick.value)}
            </Text>
          ))
        : null}
    </View>
  );
});

export interface Pointer {
  readonly index: number;
  /** Where the pointer is, relative to the plot's top-left corner. */
  readonly x: number;
  readonly y: number;
}

/** T3's chart tooltip: frosted, beside the pointer, each provider's mark, name and value. */
const Tooltip = memo(function Tooltip({
  theme,
  period,
  providers,
  metric,
  resolution,
  pointer,
  plot,
}: {
  readonly theme: PluginTheme;
  readonly period: PeriodTotals;
  readonly providers: readonly UsageProvider[];
  readonly metric: UsageMetric;
  readonly resolution: UsageResolution;
  readonly pointer: Pointer;
  readonly plot: { readonly width: number; readonly height: number };
}) {
  const [size, setSize] = useState<{ width: number; height: number } | null>(null);
  const place = tooltipPlacement(pointer, size ?? { width: 0, height: 0 }, plot);
  const muted = { color: theme.colors.foregroundMuted, ...TEXT.xs } as const;
  const figure = {
    color: theme.colors.foreground,
    ...TEXT.xs,
    fontVariant: TABULAR,
  } as const;
  const row = {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 12,
  } as const;
  return (
    <View
      pointerEvents="none"
      onLayout={(event) => {
        const { width, height } = event.nativeEvent.layout;
        setSize((prev) => (prev && prev.width === width && prev.height === height ? prev : { width, height }));
      }}
      style={{
        position: "absolute",
        zIndex: 10,
        left: place.left,
        top: place.top,
        // Hidden for the first frame, until its size is known.
        opacity: size ? 1 : 0,
        minWidth: Math.min(144, plot.width),
        maxWidth: plot.width,
        paddingHorizontal: 10,
        paddingVertical: 8,
        borderRadius: 12,
        borderWidth: 1,
        borderColor: withAlpha(theme.colors.border, 0.5),
        ...glassStyle(theme.colors.surface0, Platform.OS === "web"),
        shadowColor: "#000",
        shadowOpacity: 0.1,
        shadowRadius: 15,
        shadowOffset: { width: 0, height: 10 },
      }}
    >
      <Text style={[muted, { marginBottom: 4 }]}>{formatPeriod(resolution, period.period)}</Text>
      {providers.map((provider) => (
        <View key={provider} style={row}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
            <ProviderMark provider={provider} size={12} theme={theme} />
            <Text style={muted}>{PROVIDER_LABELS[provider]}</Text>
          </View>
          <Text style={figure}>
            {formatMetric(
              metric,
              period.byProvider[provider] ? metricValue(period.byProvider[provider], metric) : 0,
            )}
          </Text>
        </View>
      ))}
      <View
        style={[
          row,
          { borderTopWidth: 1, borderTopColor: theme.colors.border, paddingTop: 4, marginTop: 4 },
        ]}
      >
        <Text style={muted}>Total</Text>
        <Text style={figure}>{formatMetric(metric, metricValue(period, metric))}</Text>
      </View>
    </View>
  );
});

const SvgPlotLayer = memo(function SvgPlotLayer({
  width,
  side,
  svg,
  color,
}: {
  readonly width: number;
  readonly side: number;
  readonly svg: string;
  readonly color: string;
}) {
  return (
    <View pointerEvents="none" style={{ width, height: PLOT_HEIGHT, overflow: "hidden" }}>
      {/* Absolute and fixed-size so the square canvas is cropped, not shrunk to the plot height. */}
      <View
        style={{
          position: "absolute",
          top: 0,
          left: 0,
          width: side,
          height: side,
        }}
      >
        <SvgIconLeaf svg={svg} size={side} color={color} />
      </View>
    </View>
  );
});

const BarColumn = memo(function BarColumn({
  column,
  paddingHorizontal,
  colors,
  activeBackdrop,
  active,
}: {
  readonly column: StackedColumn;
  readonly paddingHorizontal: number;
  readonly colors: Readonly<Record<UsageProvider, string>>;
  readonly activeBackdrop: string;
  readonly active: boolean;
}) {
  return (
    <View
      style={{
        flex: 1,
        height: "100%",
        justifyContent: "flex-end",
        paddingHorizontal,
        backgroundColor: active ? activeBackdrop : "transparent",
        borderRadius: 3,
      }}
    >
      <View
        style={{
          height: `${column.height * 100}%`,
          flexDirection: "column-reverse",
          borderTopLeftRadius: 2,
          borderTopRightRadius: 2,
          overflow: "hidden",
        }}
      >
        {column.segments.map((segment) => (
          <View
            key={segment.provider}
            style={{ flex: segment.share, backgroundColor: colors[segment.provider] }}
          />
        ))}
      </View>
    </View>
  );
});

const BarPlotLayer = memo(function BarPlotLayer({
  width,
  ticks,
  columns,
  slot,
  borderColor,
  colors,
  activeBackdrop,
  activeIndex,
}: {
  readonly width: number;
  readonly ticks: readonly { readonly value: number; readonly y: number }[];
  readonly columns: readonly StackedColumn[];
  readonly slot: number;
  readonly borderColor: string;
  readonly colors: Readonly<Record<UsageProvider, string>>;
  readonly activeBackdrop: string;
  readonly activeIndex: number | null;
}) {
  const paddingHorizontal = Math.min(2, slot / 6);
  return (
    <View style={{ width, height: PLOT_HEIGHT }}>
      {ticks.map((tick) => (
        <View
          key={tick.value}
          style={{
            position: "absolute",
            left: 0,
            right: 0,
            top: tick.y,
            height: 1,
            backgroundColor: borderColor,
          }}
        />
      ))}
      <View
        style={{
          position: "absolute",
          left: 0,
          right: 0,
          bottom: 0,
          top: PLOT_TOP,
          flexDirection: "row",
          alignItems: "flex-end",
        }}
      >
        {columns.map((column, index) => (
          <BarColumn
            key={column.period}
            column={column}
            paddingHorizontal={paddingHorizontal}
            colors={colors}
            activeBackdrop={activeBackdrop}
            active={activeIndex === index}
          />
        ))}
      </View>
    </View>
  );
});

const StaticDotsLayer = memo(function StaticDotsLayer({
  xs,
  series,
  surfaceColor,
}: {
  readonly xs: readonly number[];
  readonly series: readonly SeriesPoints[];
  readonly surfaceColor: string;
}) {
  return (
    <View
      pointerEvents="none"
      style={{ position: "absolute", left: 0, right: 0, top: 0, bottom: 0 }}
    >
      {series.map((entry) =>
        entry.total > 0
          ? xs.map((x, index) => (
              <View
                key={`${entry.provider}-${index}`}
                testID="usage-chart-static-dot"
                style={{
                  position: "absolute",
                  left: x - STATIC_DOT_RADIUS,
                  top: (entry.ys[index] ?? PLOT_HEIGHT) - STATIC_DOT_RADIUS,
                  width: STATIC_DOT_SIZE,
                  height: STATIC_DOT_SIZE,
                  borderRadius: STATIC_DOT_RADIUS,
                  backgroundColor: surfaceColor,
                  borderWidth: 1.5,
                  borderColor: entry.color,
                }}
              />
            ))
          : null,
      )}
    </View>
  );
});

function canShowAllTicks(count: number, width: number, mode: ChartStyle): boolean {
  if (!isSparsePointCount(count) || count <= 2) return false;
  const step = mode === "bar" ? width / count : width / (count - 1);
  return step >= MIN_ALL_TICK_STEP;
}

const XAxis = memo(function XAxis({
  theme,
  periods,
  resolution,
  width,
  xs,
  mode,
  activeIndex,
}: Pick<ChartProps, "theme" | "periods" | "resolution"> & {
  readonly width: number;
  readonly xs: readonly number[];
  readonly mode: ChartStyle;
  readonly activeIndex: number | null;
}) {
  const axis = textStyles(theme).axis;
  const activeAxis = { color: theme.colors.foreground, fontWeight: "600" as const };
  const label = (period: PeriodTotals | undefined) =>
    period === undefined ? "" : formatPeriod(resolution, period.period).toUpperCase();

  if (canShowAllTicks(periods.length, width, mode)) {
    if (mode === "bar") {
      return (
        <View
          aria-hidden
          style={{
            flexDirection: "row",
            height: TEXT["3xs"].lineHeight,
            overflow: "hidden",
          }}
        >
          {periods.map((period, index) => (
            <Text
              key={period.period}
              numberOfLines={1}
              style={[
                axis,
                { flex: 1, textAlign: "center" },
                activeIndex === index ? activeAxis : null,
              ]}
            >
              {label(period)}
            </Text>
          ))}
        </View>
      );
    }

    const step = width / (periods.length - 1);
    return (
      <View aria-hidden style={{ position: "relative", height: TEXT["3xs"].lineHeight }}>
        {periods.map((period, index) => {
          const position =
            index === 0
              ? ({ position: "absolute", left: 0, top: 0 } as const)
              : index === periods.length - 1
                ? ({ position: "absolute", right: 0, top: 0 } as const)
                : ({
                    position: "absolute",
                    left: (xs[index] ?? 0) - step / 2,
                    width: step,
                    top: 0,
                    textAlign: "center",
                  } as const);
          return (
            <Text
              key={period.period}
              numberOfLines={1}
              style={[axis, position, activeIndex === index ? activeAxis : null]}
            >
              {label(period)}
            </Text>
          );
        })}
      </View>
    );
  }

  return (
    <View
      aria-hidden
      style={{
        flexDirection: "row",
        justifyContent: "space-between",
        gap: 8,
        height: TEXT["3xs"].lineHeight,
        overflow: "hidden",
      }}
    >
      <Text numberOfLines={1} style={axis}>{label(periods[0])}</Text>
      <Text numberOfLines={1} style={axis}>{label(periods[Math.floor(periods.length / 2)])}</Text>
      <Text numberOfLines={1} style={axis}>{label(periods[periods.length - 1])}</Text>
    </View>
  );
});

function Selection(
  props: ChartProps & {
    readonly period: PeriodTotals;
    readonly x: number;
    readonly pointer: Pointer;
    readonly width: number;
    readonly showGuide: boolean;
    readonly seriesPoints: readonly SeriesPoints[];
  },
) {
  return (
    <>
      {props.showGuide ? (
        <>
          <View
            pointerEvents="none"
            style={{
              position: "absolute",
              left: props.x - 0.5,
              top: PLOT_TOP,
              bottom: 0,
              width: 1,
              backgroundColor: withAlpha(props.theme.colors.foregroundMuted, 0.48),
            }}
          />
          {props.seriesPoints.map((entry) =>
            entry.total > 0 ? (
              <View
                key={entry.provider}
                testID="usage-chart-active-dot"
                pointerEvents="none"
                style={{
                  position: "absolute",
                  left: props.x - ACTIVE_DOT_RADIUS,
                  top: (entry.ys[props.pointer.index] ?? PLOT_HEIGHT) - ACTIVE_DOT_RADIUS,
                  width: ACTIVE_DOT_SIZE,
                  height: ACTIVE_DOT_SIZE,
                  borderRadius: ACTIVE_DOT_RADIUS,
                  backgroundColor: entry.color,
                  borderWidth: 2,
                  borderColor: props.theme.colors.surface0,
                }}
              />
            ) : null,
          )}
        </>
      ) : null}
      <Tooltip {...props} plot={{ width: props.width, height: PLOT_HEIGHT }} />
    </>
  );
}

function samePointer(a: Pointer | null, b: Pointer | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return a.index === b.index && Math.round(a.x) === Math.round(b.x) && Math.round(a.y) === Math.round(b.y);
}

/**
 * Which period the chart shows values for, and where its tooltip sits: the one under a hovering
 * mouse, else the one a tap pinned. A mouse click never pins, so values leave with the mouse, as in T3.
 *
 * On Web, caches `getBoundingClientRect()` for the hover session and invalidates on scroll/resize/
 * layout/leave so pointer sweeps avoid 60 `setTimeout(0)` macrotasks and 60 forced reflows.
 * On Native, coalesces `measureInWindow` so at most one measurement is in flight.
 */
export function useChartPointer(
  width: number,
  count: number,
  layout: "points" | "slots",
  insetX = 0,
) {
  const [selected, setSelected] = useState<Pointer | null>(null);
  const [hovered, setHovered] = useState<Pointer | null>(null);
  const plotRef = useRef<View>(null);
  const hoveringRef = useRef(false);
  const hoveredRef = useRef<Pointer | null>(null);
  const measureSeqRef = useRef(0);
  const measuringRef = useRef(false);
  const pendingClientRef = useRef<{ x: number; y: number } | null>(null);
  const rectRef = useRef<{ readonly left: number; readonly top: number } | null>(null);
  const scrollCleanupRef = useRef<(() => void) | null>(null);
  const paramsRef = useRef({ width, count, layout, insetX });
  paramsRef.current = { width, count, layout, insetX };
  hoveredRef.current = hovered;

  const invalidateRect = useCallback(() => {
    rectRef.current = null;
  }, []);

  useEffect(() => {
    rectRef.current = null;
  }, [width]);

  const detachScrollListeners = useCallback(() => {
    scrollCleanupRef.current?.();
    scrollCleanupRef.current = null;
  }, []);

  const ensureScrollListeners = useCallback(() => {
    if (Platform.OS !== "web" || scrollCleanupRef.current !== null || typeof window === "undefined") {
      return;
    }
    const invalidate = () => {
      rectRef.current = null;
    };
    window.addEventListener("scroll", invalidate, { capture: true, passive: true });
    window.addEventListener("resize", invalidate, { passive: true });
    scrollCleanupRef.current = () => {
      window.removeEventListener("scroll", invalidate, { capture: true });
      window.removeEventListener("resize", invalidate);
    };
  }, []);

  useEffect(() => detachScrollListeners, [detachScrollListeners]);

  const clear = useCallback(() => {
    hoveringRef.current = false;
    measuringRef.current = false;
    pendingClientRef.current = null;
    rectRef.current = null;
    measureSeqRef.current += 1;
    detachScrollListeners();
    setHovered((prev) => (prev === null ? prev : null));
    setSelected((prev) => (prev === null ? prev : null));
  }, [detachScrollListeners]);

  const handlers = useMemo(() => {
    const pointerAt = (x: number, y: number): Pointer | null => {
      const { width: w, count: c, layout: l, insetX: inset } = paramsRef.current;
      const index = periodIndexAt(x, w, c, l, inset);
      return index === null ? null : { index, x, y };
    };
    const commitHover = (next: Pointer | null) => {
      setHovered((prev) => (samePointer(prev, next) ? prev : next));
    };

    return {
      onPress: (event: GestureResponderEvent) => {
        if (hoveredRef.current !== null) return;
        const point = pressOffset(event, plotRef.current);
        if (!point) return;
        const tapped = pointerAt(point.x, point.y);
        setSelected((current) => (current?.index === tapped?.index ? null : tapped));
      },
      onPointerMove: (event: PointerEvent) => {
        const { pointerType, clientX, clientY } = event.nativeEvent;
        if (pointerType === "touch") return;
        hoveringRef.current = true;

        if (Platform.OS === "web") {
          ensureScrollListeners();
          let rect = rectRef.current;
          if (!rect) {
            const measured = boundingRectOf(plotRef.current);
            if (measured && (measured.width > 0 || measured.height > 0)) {
              rect = { left: measured.left, top: measured.top };
              rectRef.current = rect;
            }
          }
          if (rect) {
            commitHover(pointerAt(clientX - rect.left, clientY - rect.top));
            return;
          }
        }

        // Native (or fallback node without getBoundingClientRect): coalesce to 1 in-flight measurement.
        pendingClientRef.current = { x: clientX, y: clientY };
        if (measuringRef.current) return;
        measuringRef.current = true;
        const seq = ++measureSeqRef.current;
        plotRef.current?.measureInWindow((left, top) => {
          if (seq !== measureSeqRef.current) return;
          measuringRef.current = false;
          const pending = pendingClientRef.current;
          pendingClientRef.current = null;
          if (!hoveringRef.current || !pending) return;
          commitHover(pointerAt(pending.x - left, pending.y - top));
        });
      },
      onPointerLeave: () => {
        hoveringRef.current = false;
        measuringRef.current = false;
        pendingClientRef.current = null;
        rectRef.current = null;
        measureSeqRef.current += 1;
        detachScrollListeners();
        setHovered((prev) => (prev === null ? prev : null));
      },
    };
  }, [detachScrollListeners, ensureScrollListeners]);

  return {
    plotRef,
    shown: hovered ?? selected,
    clear,
    invalidateRect,
    handlers,
  };
}

interface UsagePlotInteractiveProps {
  readonly chartProps: ChartProps;
  readonly mode: ChartStyle;
  readonly width: number;
  readonly onPlotLayout: (event: LayoutChangeEvent) => void;
  readonly xs: readonly number[];
  readonly svgLayer: React.ReactNode;
  readonly staticDotsLayer: React.ReactNode;
  readonly seriesPoints: readonly SeriesPoints[];
  readonly barData: {
    readonly ticks: readonly { readonly value: number; readonly y: number }[];
    readonly columns: readonly StackedColumn[];
    readonly slot: number;
    readonly colors: Readonly<Record<UsageProvider, string>>;
    readonly activeBackdrop: string;
  } | null;
}

const UsagePlotInteractive = memo(function UsagePlotInteractive({
  chartProps,
  mode,
  width,
  onPlotLayout,
  xs,
  svgLayer,
  staticDotsLayer,
  seriesPoints,
  barData,
}: UsagePlotInteractiveProps) {
  const { periods, theme, resolution } = chartProps;
  const pointer = useChartPointer(width, periods.length, mode === "bar" ? "slots" : "points");
  const firstPeriod = periods[0]?.period;
  const clearPointer = pointer.clear;
  const invalidateRect = pointer.invalidateRect;

  useEffect(() => {
    clearPointer();
  }, [
    clearPointer,
    mode,
    chartProps.metric,
    chartProps.resolution,
    periods.length,
    firstPeriod,
    chartProps.resetKey,
  ]);

  const handleLayout = useCallback(
    (event: LayoutChangeEvent) => {
      invalidateRect();
      onPlotLayout(event);
    },
    [invalidateRect, onPlotLayout],
  );

  const shown = pointer.shown;
  const shownPeriod = shown === null ? undefined : periods[shown.index];
  const activeIndex = shown?.index ?? null;
  const activeBand =
    mode === "line" && activeIndex !== null && isSparsePointCount(periods.length)
      ? pointBandRange(activeIndex, width, periods.length)
      : null;

  return (
    <View style={{ flex: 1, gap: 4 }}>
      <Pressable
        ref={pointer.plotRef}
        accessibilityRole="image"
        accessibilityLabel="Usage chart. Point at or tap a day to see its values."
        onLayout={handleLayout}
        {...pointer.handlers}
        style={[
          { height: PLOT_HEIGHT },
          Platform.OS === "web" ? { cursor: "auto" } : null,
        ]}
      >
        {activeBand ? (
          <View
            testID="usage-chart-active-band"
            pointerEvents="none"
            style={{
              position: "absolute",
              left: activeBand.left,
              width: activeBand.width,
              top: PLOT_TOP,
              bottom: 0,
              borderRadius: 4,
              backgroundColor: withAlpha(theme.colors.foreground, 0.045),
            }}
          />
        ) : null}
        {mode === "line" ? (
          <>
            {svgLayer}
            {staticDotsLayer}
          </>
        ) : barData ? (
          <BarPlotLayer
            width={width}
            ticks={barData.ticks}
            columns={barData.columns}
            slot={barData.slot}
            borderColor={theme.colors.border}
            colors={barData.colors}
            activeBackdrop={barData.activeBackdrop}
            activeIndex={activeIndex}
          />
        ) : null}
        {shown && shownPeriod && width > 0 ? (
          <Selection
            {...chartProps}
            period={shownPeriod}
            x={xs[shown.index] ?? 0}
            pointer={shown}
            width={width}
            showGuide={mode === "line"}
            seriesPoints={seriesPoints}
          />
        ) : null}
      </Pressable>
      <XAxis
        theme={theme}
        periods={periods}
        resolution={resolution}
        width={width}
        xs={xs}
        mode={mode}
        activeIndex={activeIndex}
      />
    </View>
  );
});

const EMPTY_SERIES_POINTS: readonly SeriesPoints[] = [];

export const UsageChart = memo(function UsageChart(props: ChartProps) {
  const { theme, periods, providers, metric } = props;
  const [width, onPlotLayout] = useMeasuredWidth(props.widthCacheKey ?? "usage-chart");
  const mode: ChartStyle = !drawsSvgImages || props.chartStyle === "bar" ? "bar" : "line";
  const colors = useMemo(() => providerColors(theme), [theme]);

  const lineData = useMemo(() => {
    if (mode !== "line" || width <= 0) return null;
    const geometry = chartGeometry(periods, providers, metric, width, PLOT_HEIGHT, colors);
    const side = chartCanvasSide(geometry);
    const svg = chartSvg(geometry, theme.colors.border);
    const seriesPoints: SeriesPoints[] = geometry.series.map(({ provider, color, total, ys }) => ({
      provider,
      color,
      total,
      ys,
    }));
    return { ticks: geometry.ticks, xs: geometry.xs, side, svg, seriesPoints };
  }, [mode, width, periods, providers, metric, colors, theme.colors.border]);

  const barData = useMemo(() => {
    if (mode !== "bar" || width <= 0) return null;
    const stacked = stackedColumns(periods, providers, metric);
    const toY = (value: number) =>
      stacked.max === 0
        ? PLOT_HEIGHT
        : PLOT_HEIGHT - (value / stacked.max) * (PLOT_HEIGHT - PLOT_TOP);
    const ticks = stacked.ticks.map((value) => ({ value, y: toY(value) }));
    const slot = periods.length > 0 ? width / periods.length : 0;
    const xs = periods.map((_, index) => slot * index + slot / 2);
    return {
      ticks,
      xs,
      columns: stacked.columns,
      slot,
      colors,
      activeBackdrop: withAlpha(theme.colors.foreground, 0.06),
    };
  }, [mode, width, periods, providers, metric, colors, theme.colors.foreground]);

  const ticks = mode === "line" ? (lineData?.ticks ?? []) : (barData?.ticks ?? []);
  const xs = mode === "line" ? (lineData?.xs ?? []) : (barData?.xs ?? []);
  const seriesPoints = lineData?.seriesPoints ?? EMPTY_SERIES_POINTS;

  const svgLayer = useMemo(() => {
    if (!lineData) return null;
    return (
      <SvgPlotLayer
        width={width}
        side={lineData.side}
        svg={lineData.svg}
        color={theme.colors.foreground}
      />
    );
  }, [lineData, width, theme.colors.foreground]);

  const staticDotsLayer = useMemo(() => {
    if (!lineData || !isSparsePointCount(periods.length)) return null;
    return (
      <StaticDotsLayer
        xs={lineData.xs}
        series={lineData.seriesPoints}
        surfaceColor={theme.colors.surface0}
      />
    );
  }, [lineData, periods.length, theme.colors.surface0]);

  return (
    <View style={{ flexDirection: "row", gap: AXIS_GAP }}>
      <YAxis theme={theme} metric={metric} ticks={ticks} />
      <UsagePlotInteractive
        chartProps={props}
        mode={mode}
        width={width}
        onPlotLayout={onPlotLayout}
        xs={xs}
        svgLayer={svgLayer}
        staticDotsLayer={staticDotsLayer}
        seriesPoints={seriesPoints}
        barData={barData}
      />
    </View>
  );
});
