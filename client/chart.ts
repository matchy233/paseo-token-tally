// Ported from T3 Code (MIT, Copyright (c) 2026 T3 Tools Inc.):
// apps/web/src/components/usage/UsageProviderChart.tsx (scale and monotone curve math).
// The plugin cannot use react-native-svg, so the chart becomes an SVG string the web build shows
// as an image; native builds draw stackedColumns() with Views instead.
import { PLUGIN_SVG_ICON_MAX_BYTES } from "@getpaseo/plugin";
import type { UsageMetric } from "./aggregate.js";
import { GAP, space } from "./scale.js";

export const TICK_COUNT = 4;
export const PLOT_TOP = 8;
export const SPARSE_POINT_THRESHOLD = 14;
export type ChartStyle = "line" | "bar";

export function barGap(width: number, count: number): number {
  return width >= count * 2 * GAP.inline ? GAP.inline : 0;
}

export function isSparsePointCount(count: number): boolean {
  return count > 0 && count <= SPARSE_POINT_THRESHOLD;
}

interface Point {
  readonly x: number;
  readonly y: number;
}

interface CurveSegment {
  readonly from: Point;
  readonly c1: Point;
  readonly c2: Point;
  readonly to: Point;
}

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

export interface ChartGeometry {
  readonly width: number;
  readonly height: number;
  readonly max: number;
  readonly ticks: readonly { readonly value: number; readonly y: number }[];
  readonly xs: readonly number[];
  readonly series: readonly ChartSeries[];
}

export function niceScale(
  peak: number,
  count: number,
  minStep = 0,
): { max: number; ticks: number[] } {
  if (peak <= 0) return { max: 0, ticks: [0] };
  const rawStep = peak / count;
  const magnitude = 10 ** Math.floor(Math.log10(rawStep));
  const normalized = rawStep / magnitude;
  const step = Math.max(
    (normalized > 5 ? 10 : normalized > 2 ? 5 : normalized > 1 ? 2 : 1) * magnitude,
    minStep,
  );
  const max = Math.ceil(peak / step) * step;
  const ticks: number[] = [];
  for (let value = 0; value <= max + step * 1e-6; value += step) ticks.push(value);
  return { max, ticks };
}

/** Labels show whole tokens or whole cents, so a finer step would repeat a label. */
const minTickStep = (metric: UsageMetric) => (metric === "tokens" ? 1 : 0.01);

function slopesOf(points: readonly Point[]): number[] {
  const slopes: number[] = [];
  for (let index = 0; index < points.length - 1; index += 1) {
    const from = points[index] as Point;
    const to = points[index + 1] as Point;
    const dx = to.x - from.x;
    slopes.push(dx === 0 ? 0 : (to.y - from.y) / dx);
  }
  return slopes;
}

function initialTangents(slopes: readonly number[], count: number): number[] {
  return Array.from({ length: count }, (_, index) => {
    if (index === 0) return slopes[0] ?? 0;
    if (index === count - 1) return slopes[count - 2] ?? 0;
    const previous = slopes[index - 1] ?? 0;
    const next = slopes[index] ?? 0;
    return previous * next <= 0 ? 0 : (previous + next) / 2;
  });
}

/** Shrinks a segment's end tangents so its curve cannot overshoot either point. */
function limitSegment(tangents: number[], index: number, slope: number) {
  if (slope === 0) {
    tangents[index] = 0;
    tangents[index + 1] = 0;
    return;
  }
  const a = (tangents[index] ?? 0) / slope;
  const b = (tangents[index + 1] ?? 0) / slope;
  const magnitude = a * a + b * b;
  if (magnitude <= 9) return;
  const scale = 3 / Math.sqrt(magnitude);
  tangents[index] = scale * a * slope;
  tangents[index + 1] = scale * b * slope;
}

/** Fritsch–Carlson tangents: the curve never overshoots a data point. */
function monotoneTangents(points: readonly Point[]): readonly number[] {
  const slopes = slopesOf(points);
  const tangents = initialTangents(slopes, points.length);
  slopes.forEach((slope, index) => limitSegment(tangents, index, slope));
  return tangents;
}
function smoothCurve(points: readonly Point[]): readonly CurveSegment[] {
  if (points.length < 2) return [];
  const tangents = monotoneTangents(points);
  return points.slice(0, -1).map((from, index) => {
    const to = points[index + 1] as Point;
    const dx = to.x - from.x;
    return {
      from,
      c1: { x: from.x + dx / 3, y: from.y + ((tangents[index] ?? 0) * dx) / 3 },
      c2: { x: to.x - dx / 3, y: to.y - ((tangents[index + 1] ?? 0) * dx) / 3 },
      to,
    };
  });
}

/** Compact 0.1px coordinate formatter: trims trailing `.0` so large multi-provider SVGs stay well below Paseo's 64 KiB icon cap. */
export function compactCoord(value: number): string {
  const rounded = Math.round(value * 10) / 10;
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
}

const coordinate = (point: Point) => `${compactCoord(point.x)},${compactCoord(point.y)}`;

function curvePath(segments: readonly CurveSegment[]): string {
  const first = segments[0];
  if (first === undefined) return "";
  const parts = new Array<string>(segments.length + 1);
  parts[0] = `M${coordinate(first.from)}`;
  for (let i = 0; i < segments.length; i += 1) {
    const segment = segments[i]!;
    parts[i + 1] = `C${coordinate(segment.c1)} ${coordinate(segment.c2)} ${coordinate(segment.to)}`;
  }
  return parts.join(" ");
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
    (max, entry) => entry.values.reduce((inner, value) => Math.max(inner, value), max),
    0,
  );
  const scale = niceScale(peak, TICK_COUNT, minTickStep(metric));
  const toY = (value: number) =>
    scale.max === 0 ? height : height - (value / scale.max) * (height - PLOT_TOP);
  const stepX = periods.length < 2 ? 0 : width / (periods.length - 1);
  const xs = periods.map((_, index) => index * stepX);
  const drawn = series
    .map(({ key, color, values }): ChartSeries => {
      const ys = values.map(toY);
      const line = curvePath(
        smoothCurve(ys.map((y, index) => ({ x: xs[index] ?? 0, y }))),
      );
      return {
        key,
        color,
        total: values.reduce((sum, value) => sum + value, 0),
        ys,
        line,
        area: line === "" ? "" : `${line} L${width},${height} L0,${height} Z`,
      };
    })
    .sort((left, right) => right.total - left.total);
  return {
    width,
    height,
    max: scale.max,
    ticks: scale.ticks.map((value) => ({ value, y: toY(value) })),
    xs,
    series: drawn,
  };
}

/**
 * The plot as images to stack in order, the first at the back. A long range with many lines does
 * not fit in one image, because Paseo rejects an SVG over 64 KiB.
 */
export function chartSvgs(geometry: ChartGeometry, gridColor: string): readonly string[] {
  const { width } = geometry;
  const w = compactCoord(width);
  const grid = geometry.ticks.map(({ y }) => {
    const yf = compactCoord(y);
    return `<line x1="0" x2="${w}" y1="${yf}" y2="${yf}" stroke="${gridColor}" stroke-width="1"/>`;
  });
  const areas = geometry.series.map(
    (series) => `<path d="${series.area}" fill="${series.color}" fill-opacity="0.12"/>`,
  );
  const lines = geometry.series.map(
    (series) =>
      `<path d="${series.line}" fill="none" stroke="${series.color}" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>`,
  );
  // Paseo's Icon renders SVG at size x size, so draw on a square canvas and crop it in the view.
  const side = chartCanvasSide(geometry);
  const open = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${side} ${side}">`;
  const close = "</svg>";
  const room = PLUGIN_SVG_ICON_MAX_BYTES - open.length - close.length;
  const layers: string[] = [];
  let body = "";
  for (const shape of [...grid, ...areas, ...lines]) {
    if (body !== "" && body.length + shape.length > room) {
      layers.push(body);
      body = "";
    }
    body += shape;
  }
  layers.push(body);
  return layers.map((shapes) => `${open}${shapes}${close}`);
}

/** Side of the square canvas that holds a `width` x `height` plot at its top-left corner. */
export function chartCanvasSide({ width, height }: { width: number; height: number }): number {
  return Math.max(width, height);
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
  const effectiveInset = insetX > 0 && width > insetX * 2 ? insetX : 0;
  const fraction = Math.min(1, Math.max(0, (x - effectiveInset) / (width - effectiveInset * 2)));
  return layout === "points"
    ? Math.round(fraction * (count - 1))
    : Math.min(count - 1, Math.floor(fraction * count));
}

export interface PointBand {
  readonly left: number;
  readonly width: number;
}

/** Exact horizontal snap zone corresponding to `periodIndexAt(..., "points")`. */
export function pointBandRange(index: number, width: number, count: number): PointBand | null {
  if (width <= 0 || index < 0 || index >= count) return null;
  const stepX = width / (count - 1);
  const left = index === 0 ? 0 : (index - 0.5) * stepX;
  const right = index === count - 1 ? width : (index + 0.5) * stepX;
  return { left, width: right - left };
}

export interface StackedColumn {
  readonly period: string;
  readonly total: number;
  /** Column height as a share of the scale's max, 0–1. */
  readonly height: number;
  /** Each series' part of this column, bottom first. */
  readonly segments: readonly { readonly key: string; readonly color: string; readonly share: number }[];
}

export interface StackedChart {
  readonly max: number;
  readonly ticks: readonly number[];
  readonly columns: readonly StackedColumn[];
}

/** Native fallback: one stacked bar per period. */
export function stackedColumns(
  periods: readonly string[],
  series: readonly SeriesValues[],
  metric: UsageMetric,
): StackedChart {
  const totals = periods.map((_, index) =>
    series.reduce((sum, entry) => sum + (entry.values[index] ?? 0), 0),
  );
  const scale = niceScale(Math.max(0, ...totals), TICK_COUNT, minTickStep(metric));
  const columns = periods.map((period, index): StackedColumn => {
    const total = totals[index] ?? 0;
    return {
      period,
      total,
      height: scale.max > 0 ? total / scale.max : 0,
      segments:
        total > 0
          ? series
              .map(({ key, color, values }) => ({ key, color, share: (values[index] ?? 0) / total }))
              .filter((segment) => segment.share > 0)
          : [],
    };
  });
  return { ...scale, columns };
}

const TOOLTIP_GAP = space(3);

interface Size {
  readonly width: number;
  readonly height: number;
}

/** One axis of T3's placement: after the pointer when it fits, else before it, then kept inside. */
function placeAlong(pointer: number, size: number, room: number): number {
  const preferred =
    pointer + TOOLTIP_GAP + size <= room ? pointer + TOOLTIP_GAP : pointer - TOOLTIP_GAP - size;
  return Math.min(Math.max(0, preferred), Math.max(0, room - size));
}

/** T3's chart tooltip follows the pointer: 12px right of and below it, flipped near the plot's edges. */
export function tooltipPlacement(
  pointer: { readonly x: number; readonly y: number },
  size: Size,
  plot: Size,
): { left: number; top: number } {
  return {
    left: placeAlong(pointer.x, size.width, plot.width),
    top: placeAlong(pointer.y, size.height, plot.height),
  };
}
