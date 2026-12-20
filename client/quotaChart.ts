// Pure geometry and SVG generator for PlanUsageHistoryChart (0–100% remaining quota).
// Follows client/chart.ts conventions: finite-number guards, straight <path> segments,
// square viewBox for Paseo's Icon renderer, and no <defs>, gradients, or id attributes.
import type { QuotaBarPoint, QuotaResetEvent } from "../shared/contracts/quota.js";
import { chartCanvasSide } from "./chart.js";
import { parseRgb, type Rgb } from "./glass.js";

export const QUOTA_PLOT_HEIGHT = 156;
export const QUOTA_PLOT_TOP = 6;
export const QUOTA_PLOT_BOTTOM = 4;
export const QUOTA_PLOT_INSET_X = 4;

export interface QuotaPoint {
  readonly index: number;
  readonly x: number;
  readonly y: number;
  readonly remainingPct: number;
}

export interface QuotaLineRun {
  readonly points: readonly QuotaPoint[];
  readonly linePath: string;
  readonly areaPath: string;
}

export interface QuotaChartGeometry {
  readonly width: number;
  readonly height: number;
  readonly xs: readonly number[];
  readonly values: readonly (number | null)[];
  readonly ys: readonly (number | null)[];
  readonly runs: readonly QuotaLineRun[];
  readonly isolatedPoints: readonly QuotaPoint[];
  readonly resetIndices: readonly number[];
}

function finitePct(value: unknown): number | null {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  return Math.max(0, Math.min(100, value));
}

function finiteMs(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function collectResetTimes(resets: readonly QuotaResetEvent[]): number[] {
  const times: number[] = [];
  for (const reset of resets) {
    const ms = finiteMs(reset.detectedAtMs);
    if (ms !== null) times.push(ms);
  }
  return times;
}

/**
 * Bucket indices where a reset occurred, derived from either `bar.hasReset` or a
 * `series.resets[].detectedAtMs` falling inside `[bar.bucketStartMs, bar.bucketEndMs)`.
 */
export function resetMarkerIndices(
  bars: readonly QuotaBarPoint[],
  resets: readonly QuotaResetEvent[] = [],
): number[] {
  const resetTimes = collectResetTimes(resets);
  const indices: number[] = [];
  for (let i = 0; i < bars.length; i += 1) {
    const bar = bars[i]!;
    const start = finiteMs(bar.bucketStartMs);
    const end = finiteMs(bar.bucketEndMs);
    const eventInBucket =
      start !== null &&
      end !== null &&
      resetTimes.some((ms) => ms >= start && ms < end);
    if (bar.hasReset || eventInBucket) indices.push(i);
  }
  return indices;
}

function hasResetBoundaryBetween(
  prev: QuotaBarPoint,
  curr: QuotaBarPoint,
  resetTimes: readonly number[],
): boolean {
  if (curr.hasReset) return true;
  const prevEnd = finiteMs(prev.bucketEndMs);
  const currStart = finiteMs(curr.bucketStartMs);
  const currEnd = finiteMs(curr.bucketEndMs);
  if (prevEnd === null || currStart === null || currEnd === null) return false;
  const boundaryStart = Math.min(prevEnd, currStart);
  return resetTimes.some((ms) => ms >= boundaryStart && ms < currEnd);
}

function coord(point: { readonly x: number; readonly y: number }): string {
  return `${point.x.toFixed(2)},${point.y.toFixed(2)}`;
}

function linePathOf(points: readonly QuotaPoint[]): string {
  if (points.length < 2) return "";
  return points.map((pt, i) => `${i === 0 ? "M" : "L"}${coord(pt)}`).join(" ");
}

function areaPathOf(points: readonly QuotaPoint[], baselineY: number): string {
  if (points.length < 2) return "";
  const first = points[0]!;
  const last = points[points.length - 1]!;
  return `${linePathOf(points)} L${last.x.toFixed(2)},${baselineY.toFixed(2)} L${first.x.toFixed(2)},${baselineY.toFixed(2)} Z`;
}

/**
 * Computes line/area geometry for a 0–100% quota history series.
 * Lines break across missing/non-finite buckets and across reset boundaries so a
 * reset rebound never draws a misleading diagonal jump across samples.
 */
export function quotaChartGeometry(
  bars: readonly QuotaBarPoint[],
  resets: readonly QuotaResetEvent[],
  width: number,
  height: number = QUOTA_PLOT_HEIGHT,
): QuotaChartGeometry {
  const safeWidth = Number.isFinite(width) && width > 0 ? width : 0;
  const safeHeight = Number.isFinite(height) && height > 0 ? height : QUOTA_PLOT_HEIGHT;
  const drawableHeight = Math.max(1, safeHeight - QUOTA_PLOT_TOP - QUOTA_PLOT_BOTTOM);
  const baselineY = safeHeight - QUOTA_PLOT_BOTTOM;
  const toY = (pct: number) => QUOTA_PLOT_TOP + (1 - pct / 100) * drawableHeight;

  const resetTimes = collectResetTimes(resets);
  const resetIndices = resetMarkerIndices(bars, resets);

  const count = bars.length;
  const insetX = safeWidth > QUOTA_PLOT_INSET_X * 2 ? QUOTA_PLOT_INSET_X : 0;
  const drawableWidth = Math.max(0, safeWidth - insetX * 2);
  const stepX = count < 2 ? 0 : drawableWidth / (count - 1);
  const xs = bars.map((_, index) => (count === 1 ? safeWidth / 2 : insetX + index * stepX));
  const values = bars.map((bar) => finitePct(bar.remainingPct));
  const ys = values.map((val) => (val === null ? null : toY(val)));

  const runs: QuotaLineRun[] = [];
  const isolatedPoints: QuotaPoint[] = [];
  let current: QuotaPoint[] = [];

  const flush = () => {
    if (current.length === 1) {
      isolatedPoints.push(current[0]!);
    } else if (current.length >= 2) {
      runs.push({
        points: current,
        linePath: linePathOf(current),
        areaPath: areaPathOf(current, baselineY),
      });
    }
    current = [];
  };

  for (let i = 0; i < count; i += 1) {
    const val = values[i]!;
    if (val === null) {
      flush();
      continue;
    }
    if (current.length > 0 && hasResetBoundaryBetween(bars[i - 1]!, bars[i]!, resetTimes)) {
      flush();
    }
    current.push({ index: i, x: xs[i]!, y: ys[i]!, remainingPct: val });
  }
  flush();

  return {
    width: safeWidth,
    height: safeHeight,
    xs,
    values,
    ys,
    runs,
    isolatedPoints,
    resetIndices,
  };
}

/** Builds a square-viewBox SVG containing only straight `<path>` and `<circle>` primitives. */
export function quotaChartSvg(geometry: QuotaChartGeometry, strokeColor: string): string {
  const side = Math.max(1, chartCanvasSide(geometry));
  const areas = geometry.runs.map(
    (run) => `<path d="${run.areaPath}" fill="${strokeColor}" fill-opacity="0.12"/>`,
  );
  const lines = geometry.runs.map(
    (run) =>
      `<path d="${run.linePath}" fill="none" stroke="${strokeColor}" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>`,
  );
  const dots = geometry.isolatedPoints.map(
    (pt) => `<circle cx="${pt.x.toFixed(2)}" cy="${pt.y.toFixed(2)}" r="2.5" fill="${strokeColor}"/>`,
  );
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${side} ${side}">${[...areas, ...lines, ...dots].join("")}</svg>`;
}

function relativeLuminance([r, g, b]: Rgb): number {
  const channel = (value: number) => {
    const s = value / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}

export function contrastRatio(foreground: string, background: string): number | null {
  const fg = parseRgb(foreground);
  const bg = parseRgb(background);
  if (!fg || !bg) return null;
  const l1 = relativeLuminance(fg);
  const l2 = relativeLuminance(bg);
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return (lighter + 0.05) / (darker + 0.05);
}

function mixRgb(from: Rgb, to: Rgb, amount: number): string {
  const blend = (a: number, b: number) => Math.round(a + (b - a) * amount);
  const hex = (n: number) => Math.max(0, Math.min(255, n)).toString(16).padStart(2, "0");
  return `#${hex(blend(from[0], to[0]))}${hex(blend(from[1], to[1]))}${hex(blend(from[2], to[2]))}`;
}

/**
 * Ensures a chart stroke/bar color meets WCAG non-text contrast (>= `minRatio`:1) against
 * `surface` by nudging it linearly toward `foreground` when needed.
 */
export function ensureChartContrast(
  color: string,
  surface: string,
  foreground: string,
  minRatio = 3,
): string {
  const initial = contrastRatio(color, surface);
  if (initial === null || initial >= minRatio) return color;
  const from = parseRgb(color);
  const to = parseRgb(foreground);
  if (!from || !to) return foreground;
  for (let step = 1; step <= 10; step += 1) {
    const candidate = mixRgb(from, to, step / 10);
    const ratio = contrastRatio(candidate, surface);
    if (ratio !== null && ratio >= minRatio) return candidate;
  }
  return foreground;
}
