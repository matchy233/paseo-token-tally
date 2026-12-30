// Ported from T3 Code (MIT, Copyright (c) 2026 T3 Tools Inc.):
// apps/web/src/components/usage/UsageProviderChart.tsx (scale and monotone curve math).
// Plugins cannot import react-native-svg, so a plot is an SVG string that Paseo's Icon draws.
import { PLUGIN_SVG_ICON_MAX_BYTES } from "@getpaseo/plugin";
import type { UsageMetric } from "./aggregate.js";
import { GAP, space } from "./scale.js";

const TICK_COUNT = 4;
export const PLOT_TOP = 8;
export const SPARSE_POINT_THRESHOLD = 14;
export type ChartStyle = "line" | "bar";

export interface Point {
  readonly x: number;
  readonly y: number;
}

export interface Size {
  readonly width: number;
  readonly height: number;
}

/** A slice or bar of a breakdown chart, which stands for its own row or for those it names. */
export interface ChartPart {
  readonly id: string;
  readonly memberKeys?: readonly string[];
}

/** The part to light up while `key`, a row or a part, is under the pointer. */
export function partIdForKey(parts: readonly ChartPart[], key: string | null): string | null {
  if (key === null) return null;
  const part =
    parts.find(({ id, memberKeys }) => id === key && memberKeys?.length !== 0) ??
    parts.find(({ memberKeys }) => memberKeys?.includes(key));
  return part?.id ?? null;
}

/** The rows to light up while `id`, a row or a part, is under the pointer. */
export const partKeys = (parts: readonly ChartPart[], id: string | null): ReadonlySet<string> =>
  new Set(id === null ? [] : (parts.find((part) => part.id === id)?.memberKeys ?? [id]));

export function barGap(width: number, count: number): number {
  return width >= count * 2 * GAP.inline ? GAP.inline : 0;
}

export function isSparsePointCount(count: number): boolean {
  return count > 0 && count <= SPARSE_POINT_THRESHOLD;
}

/** Rounded to 0.1px, so a chart with many lines stays well below Paseo's 64 KiB icon limit. */
export const compactCoord = (value: number): string => String(Math.round(value * 10) / 10);

export const svgCoord = ({ x, y }: Point): string => `${compactCoord(x)},${compactCoord(y)}`;

export function linePathOf(points: readonly Point[]): string {
  return points.length < 2 ? "" : `M${points.map(svgCoord).join(" L")}`;
}

export const ROUND_ENDS = ' stroke-linejoin="round" stroke-linecap="round"';

export const svgLine = (path: string, color: string, width: number, more = "") =>
  `<path d="${path}" fill="none" stroke="${color}" stroke-width="${width}"${more}/>`;

export const svgArea = (path: string, color: string, opacity: number) =>
  `<path d="${path}" fill="${color}" fill-opacity="${opacity}"/>`;

export const svgDot = ({ x, y }: Point, radius: number, fill: string, more = "") =>
  `<circle cx="${compactCoord(x)}" cy="${compactCoord(y)}" r="${radius}" fill="${fill}"${more}/>`;

/** Paseo's Icon draws at size x size, so plots use a square canvas that their view crops. */
export const chartCanvasSide = ({ width, height }: Size): number => Math.max(1, width, height);

export const svgCanvas = (side: number, shapes: string) =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${side} ${side}">${shapes}</svg>`;

/** One line or bar part: a value for every period of the chart. */
export interface SeriesValues {
  readonly key: string;
  readonly color: string;
  readonly values: readonly number[];
}

export interface ChartSeries {
  readonly key: string;
  readonly color: string;
  readonly total: number;
  readonly ys: readonly number[];
  readonly line: string;
  readonly area: string;
}

export interface ChartTick {
  readonly value: number;
  readonly y: number;
}

export interface ChartGeometry extends Size {
  readonly ticks: readonly ChartTick[];
  readonly xs: readonly number[];
  readonly series: readonly ChartSeries[];
}

/** A scale from zero to a round number above the peak, with its ticks. */
function valueScale(peak: number, metric: UsageMetric, height: number) {
  if (peak <= 0) return { max: 0, ticks: [{ value: 0, y: height }], toY: () => height };
  const rawStep = peak / TICK_COUNT;
  const magnitude = 10 ** Math.floor(Math.log10(rawStep));
  const normalized = rawStep / magnitude;
  const step = Math.max(
    (normalized > 5 ? 10 : normalized > 2 ? 5 : normalized > 1 ? 2 : 1) * magnitude,
    // Labels show whole tokens or whole cents, so a finer step would repeat a label.
    metric === "tokens" ? 1 : 0.01,
  );
  const max = Math.ceil(peak / step) * step;
  const toY = (value: number) => height - (value / max) * (height - PLOT_TOP);
  const ticks: ChartTick[] = [];
  for (let value = 0; value <= max + step * 1e-6; value += step) {
    ticks.push({ value, y: toY(value) });
  }
  return { max, ticks, toY };
}

/** Fritsch–Carlson tangents, so the curve never overshoots a data point. */
function monotoneTangents(slopes: readonly number[]): number[] {
  const tangents = Array.from({ length: slopes.length + 1 }, (_, index) => {
    const before = slopes[index - 1] ?? slopes[index]!;
    const after = slopes[index] ?? before;
    return before * after <= 0 ? 0 : (before + after) / 2;
  });
  slopes.forEach((slope, index) => {
    if (slope === 0) {
      tangents[index] = 0;
      tangents[index + 1] = 0;
      return;
    }
    const a = tangents[index]! / slope;
    const b = tangents[index + 1]! / slope;
    const size = a * a + b * b;
    if (size <= 9) return;
    const scale = 3 / Math.sqrt(size);
    tangents[index] = scale * a * slope;
    tangents[index + 1] = scale * b * slope;
  });
  return tangents;
}

function curvePath(points: readonly Point[]): string {
  if (points.length < 2) return "";
  const ends = points.slice(1);
  const tangents = monotoneTangents(
    ends.map((to, index) => (to.y - points[index]!.y) / (to.x - points[index]!.x)),
  );
  const curves = ends.map((to, index) => {
    const from = points[index]!;
    const dx = to.x - from.x;
    const c1 = { x: from.x + dx / 3, y: from.y + (tangents[index]! * dx) / 3 };
    const c2 = { x: to.x - dx / 3, y: to.y - (tangents[index + 1]! * dx) / 3 };
    return `C${svgCoord(c1)} ${svgCoord(c2)} ${svgCoord(to)}`;
  });
  return `M${svgCoord(points[0]!)} ${curves.join(" ")}`;
}

export function chartGeometry(
  periods: readonly string[],
  series: readonly SeriesValues[],
  metric: UsageMetric,
  width: number,
  height: number,
): ChartGeometry {
  // Layered series each start at zero; summing peaks would waste plot height.
  const peak = series.reduce(
    (max, { values }) => values.reduce((inner, value) => Math.max(inner, value), max),
    0,
  );
  const { ticks, toY } = valueScale(peak, metric, height);
  const step = periods.length < 2 ? 0 : width / (periods.length - 1);
  const xs = periods.map((_, index) => index * step);
  const drawn = series.map(({ key, color, values }): ChartSeries => {
    const ys = values.map(toY);
    const line = curvePath(ys.map((y, index) => ({ x: xs[index]!, y })));
    return {
      key,
      color,
      total: values.reduce((sum, value) => sum + value, 0),
      ys,
      line,
      area: line && `${line} L${width},${height} L0,${height} Z`,
    };
  });
  return {
    width,
    height,
    ticks,
    xs,
    series: drawn.sort((left, right) => right.total - left.total),
  };
}

/**
 * The plot as images to stack in order, the first at the back. A long range with many lines does
 * not fit in one image, because Paseo rejects an SVG over 64 KiB.
 */
export function chartSvgs(geometry: ChartGeometry, gridColor: string): readonly string[] {
  const side = chartCanvasSide(geometry);
  const right = compactCoord(geometry.width);
  const shapes = [
    ...geometry.ticks.map((tick) => {
      const y = compactCoord(tick.y);
      return `<line x1="0" x2="${right}" y1="${y}" y2="${y}" stroke="${gridColor}" stroke-width="1"/>`;
    }),
    ...geometry.series.map(({ area, color }) => svgArea(area, color, 0.12)),
    ...geometry.series.map(({ line, color }) => svgLine(line, color, 2, ROUND_ENDS)),
  ];
  const room = PLUGIN_SVG_ICON_MAX_BYTES - svgCanvas(side, "").length;
  const layers: string[] = [];
  let layer = "";
  for (const shape of shapes) {
    if (layer !== "" && layer.length + shape.length > room) {
      layers.push(layer);
      layer = "";
    }
    layer += shape;
  }
  return [...layers, layer].map((drawing) => svgCanvas(side, drawing));
}

/**
 * The period under a tap at `x`. The area chart puts points on both edges ("points"); the bar
 * chart gives each period an equal slot ("slots").
 */
export function periodIndexAt(
  x: number,
  width: number,
  count: number,
  layout: "points" | "slots",
  insetX = 0,
): number | null {
  if (count === 0 || width <= 0) return null;
  const inset = width > insetX * 2 ? insetX : 0;
  const fraction = Math.min(1, Math.max(0, (x - inset) / (width - inset * 2)));
  return layout === "points"
    ? Math.round(fraction * (count - 1))
    : Math.min(count - 1, Math.floor(fraction * count));
}

/** Exact horizontal snap zone corresponding to `periodIndexAt(..., "points")`. */
export function pointBandRange(
  index: number,
  width: number,
  count: number,
): { readonly left: number; readonly width: number } | null {
  if (width <= 0 || index < 0 || index >= count) return null;
  const step = width / (count - 1);
  const left = index === 0 ? 0 : (index - 0.5) * step;
  const right = index === count - 1 ? width : (index + 0.5) * step;
  return { left, width: right - left };
}

export interface StackedColumn {
  readonly period: string;
  /** Column height as a share of the scale's max, 0–1. */
  readonly height: number;
  /** Each series' part of this column, bottom first. */
  readonly segments: readonly {
    readonly key: string;
    readonly color: string;
    readonly share: number;
  }[];
}

export interface StackedChart {
  readonly ticks: readonly ChartTick[];
  readonly xs: readonly number[];
  readonly columns: readonly StackedColumn[];
}

/** One stacked bar per period. */
export function stackedColumns(
  periods: readonly string[],
  series: readonly SeriesValues[],
  metric: UsageMetric,
  width: number,
  height: number,
): StackedChart {
  const totals = periods.map((_, index) =>
    series.reduce((sum, { values }) => sum + (values[index] ?? 0), 0),
  );
  const { max, ticks } = valueScale(Math.max(0, ...totals), metric, height);
  const slot = width / periods.length;
  return {
    ticks,
    xs: periods.map((_, index) => slot * index + slot / 2),
    columns: periods.map((period, index) => {
      const total = totals[index]!;
      return {
        period,
        height: total > 0 ? total / max : 0,
        segments: series
          .map(({ key, color, values }) => ({ key, color, share: (values[index] ?? 0) / total }))
          .filter(({ share }) => share > 0),
      };
    }),
  };
}

const TOOLTIP_GAP = space(3);

/** One axis of T3's placement: after the pointer when it fits, else before it, then kept inside. */
function placeAlong(pointer: number, size: number, room: number): number {
  const after = pointer + TOOLTIP_GAP;
  const preferred = after + size <= room ? after : pointer - TOOLTIP_GAP - size;
  return Math.min(Math.max(0, preferred), Math.max(0, room - size));
}

/** T3's chart tooltip follows the pointer: 12px right of and below it, flipped near the plot's edges. */
export function tooltipPlacement(
  pointer: Point,
  size: Size,
  plot: Size,
): { left: number; top: number } {
  return {
    left: placeAlong(pointer.x, size.width, plot.width),
    top: placeAlong(pointer.y, size.height, plot.height),
  };
}
