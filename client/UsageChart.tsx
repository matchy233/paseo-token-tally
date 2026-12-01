// Ported from T3 Code (MIT, Copyright (c) 2026 T3 Tools Inc.):
// apps/web/src/components/usage/UsageProviderChart.tsx (layout, axes, tooltip content).
import type { PluginTheme } from "@getpaseo/plugin";
import { useRef, useState } from "react";
import { Icon } from "@getpaseo/plugin/client/ui";
import { Pressable, Text, View, type GestureResponderEvent, type PointerEvent } from "react-native";
import type { UsageProvider, UsageResolution } from "../shared/usage.js";
import { metricValue, type PeriodTotals, type UsageMetric } from "./aggregate.js";
import {
  chartCanvasSide,
  chartGeometry,
  chartSvg,
  periodIndexAt,
  PLOT_TOP,
  stackedColumns,
  tooltipPlacement,
} from "./chart.js";
import { breakdownHourLabel, formatDayShort, formatTokens, formatUsd } from "./format.js";
import { glassStyle, withAlpha } from "./glass.js";
import { drawsSvgImages } from "./platform.js";
import { PROVIDER_LABELS, ProviderMark, providerColors } from "./providers.js";
import { TABULAR } from "./scale.js";
import { textStyles } from "./ui.js";

const PLOT_HEIGHT = 224;
const AXIS_WIDTH = 56;
const AXIS_GAP = 8;

interface ChartProps {
  readonly theme: PluginTheme;
  readonly periods: readonly PeriodTotals[];
  readonly providers: readonly UsageProvider[];
  readonly metric: UsageMetric;
  readonly resolution: UsageResolution;
}

export function formatMetric(metric: UsageMetric, value: number): string {
  return metric === "cost" ? formatUsd(value) : formatTokens(value);
}

/** `windowPeriods` is every bucket of the window, so the two ends of a repeated hour get dates. */
export function formatPeriod(
  resolution: UsageResolution,
  period: string,
  windowPeriods: readonly string[] = [],
): string {
  return resolution === "hour"
    ? breakdownHourLabel(period, windowPeriods)
    : formatDayShort(period);
}

interface Scale {
  readonly ticks: readonly { readonly value: number; readonly y: number }[];
}

function YAxis({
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
}

interface Pointer {
  readonly index: number;
  /** Where the pointer is, relative to the plot's top-left corner. */
  readonly x: number;
  readonly y: number;
}

/** T3's chart tooltip: frosted, beside the pointer, each provider's mark, name and value. */
function Tooltip({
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
  const muted = { color: theme.colors.foregroundMuted, fontSize: 12, lineHeight: 16 } as const;
  const figure = {
    color: theme.colors.foreground,
    fontSize: 12,
    lineHeight: 16,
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
      onLayout={(event) =>
        setSize({ width: event.nativeEvent.layout.width, height: event.nativeEvent.layout.height })
      }
      style={{
        position: "absolute",
        zIndex: 10,
        left: place.left,
        top: place.top,
        // Hidden for the first frame, until its size is known.
        opacity: size ? 1 : 0,
        minWidth: 144,
        maxWidth: plot.width,
        paddingHorizontal: 10,
        paddingVertical: 8,
        borderRadius: 12,
        borderWidth: 1,
        borderColor: withAlpha(theme.colors.border, 0.5),
        ...glassStyle(theme.colors.surface0, drawsSvgImages),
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
}

function svgPlot({
  theme,
  periods,
  providers,
  metric,
  width,
}: ChartProps & { readonly width: number }) {
  const geometry = chartGeometry(
    periods,
    providers,
    metric,
    width,
    PLOT_HEIGHT,
    providerColors(theme),
  );
  return {
    ticks: geometry.ticks,
    xs: geometry.xs,
    plot: (
      <View style={{ width, height: PLOT_HEIGHT, overflow: "hidden" }}>
        {/* Absolute and fixed-size so the square canvas is cropped, not shrunk to the plot height. */}
        <View
          style={{
            position: "absolute",
            top: 0,
            left: 0,
            width: chartCanvasSide(geometry),
            height: chartCanvasSide(geometry),
          }}
        >
          <Icon
            icon={{ svg: chartSvg(geometry, theme.colors.border) }}
            size={chartCanvasSide(geometry)}
            color={theme.colors.foreground}
          />
        </View>
      </View>
    ),
  };
}

function barPlot({
  theme,
  periods,
  providers,
  metric,
  width,
}: ChartProps & { readonly width: number }) {
  const stacked = stackedColumns(periods, providers, metric);
  const colors = providerColors(theme);
  const toY = (value: number) =>
    stacked.max === 0
      ? PLOT_HEIGHT
      : PLOT_HEIGHT - (value / stacked.max) * (PLOT_HEIGHT - PLOT_TOP);
  const ticks = stacked.ticks.map((value) => ({ value, y: toY(value) }));
  const slot = periods.length > 0 ? width / periods.length : 0;
  return {
    ticks,
    xs: periods.map((_, index) => slot * index + slot / 2),
    plot: (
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
              backgroundColor: theme.colors.border,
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
          {stacked.columns.map((column) => (
            <View
              key={column.period}
              style={{
                flex: 1,
                height: "100%",
                justifyContent: "flex-end",
                paddingHorizontal: Math.min(2, slot / 6),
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
          ))}
        </View>
      </View>
    ),
  };
}

function XAxis({
  theme,
  periods,
  resolution,
}: Pick<ChartProps, "theme" | "periods" | "resolution">) {
  const axis = textStyles(theme).axis;
  const label = (period: PeriodTotals | undefined) =>
    period === undefined ? "" : formatPeriod(resolution, period.period).toUpperCase();
  return (
    <View
      aria-hidden
      style={{
        flexDirection: "row",
        justifyContent: "space-between",
        paddingLeft: AXIS_WIDTH + AXIS_GAP,
      }}
    >
      <Text style={axis}>{label(periods[0])}</Text>
      <Text style={axis}>{label(periods[Math.floor(periods.length / 2)])}</Text>
      <Text style={axis}>{label(periods[periods.length - 1])}</Text>
    </View>
  );
}

function Selection(
  props: ChartProps & {
    readonly period: PeriodTotals;
    readonly x: number;
    readonly pointer: Pointer;
    readonly width: number;
  },
) {
  return (
    <>
      <View
        pointerEvents="none"
        style={{
          position: "absolute",
          left: props.x,
          top: PLOT_TOP,
          bottom: 0,
          width: 1,
          backgroundColor: props.theme.colors.foregroundMuted,
        }}
      />
      <Tooltip {...props} plot={{ width: props.width, height: PLOT_HEIGHT }} />
    </>
  );
}

/**
 * Which period the chart shows values for, and where its tooltip sits: the one under a hovering
 * mouse, else the one a tap pinned. A mouse click never pins, so values leave with the mouse, as in T3.
 */
function useChartPointer(width: number, count: number) {
  const [selected, setSelected] = useState<Pointer | null>(null);
  const [hovered, setHovered] = useState<Pointer | null>(null);
  const plotRef = useRef<View>(null);
  const pointerAt = (x: number, y: number): Pointer | null => {
    const index = periodIndexAt(x, width, count, drawsSvgImages ? "points" : "slots");
    return index === null ? null : { index, x, y };
  };
  return {
    plotRef,
    shown: hovered ?? selected,
    handlers: {
      onPress: (event: GestureResponderEvent) => {
        if (hovered !== null) return;
        const tapped = pointerAt(event.nativeEvent.locationX, event.nativeEvent.locationY);
        setSelected((current) => (current?.index === tapped?.index ? null : tapped));
      },
      onPointerMove: (event: PointerEvent) => {
        const { pointerType, clientX, clientY } = event.nativeEvent;
        if (pointerType === "touch") return;
        // Measured on each move: the page may have scrolled since the pointer came in.
        plotRef.current?.measureInWindow((left, top) =>
          setHovered(pointerAt(clientX - left, clientY - top)),
        );
      },
      onPointerLeave: () => setHovered(null),
    },
  };
}

export function UsageChart(props: ChartProps) {
  const { theme, periods } = props;
  const [width, setWidth] = useState(0);
  const pointer = useChartPointer(width, periods.length);
  const drawn = width > 0 ? (drawsSvgImages ? svgPlot : barPlot)({ ...props, width }) : null;
  const shown = pointer.shown;
  const shownPeriod = shown === null ? undefined : periods[shown.index];
  return (
    <View style={{ gap: 4 }}>
      <View style={{ flexDirection: "row", gap: AXIS_GAP }}>
        <YAxis theme={theme} metric={props.metric} ticks={drawn?.ticks ?? []} />
        <Pressable
          ref={pointer.plotRef}
          accessibilityRole="image"
          accessibilityLabel="Usage chart. Point at or tap a day to see its values."
          onLayout={(event) => setWidth(Math.floor(event.nativeEvent.layout.width))}
          {...pointer.handlers}
          style={{ flex: 1, height: PLOT_HEIGHT, cursor: "auto" }}
        >
          {drawn?.plot}
          {shown && shownPeriod && drawn ? (
            <Selection
              {...props}
              period={shownPeriod}
              x={drawn.xs[shown.index] ?? 0}
              pointer={shown}
              width={width}
            />
          ) : null}
        </Pressable>
      </View>
      <XAxis {...props} />
    </View>
  );
}
