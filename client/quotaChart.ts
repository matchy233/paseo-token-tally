// Pure geometry and SVG generator for PlanUsageHistoryChart (0–100% remaining quota).
// Follows client/chart.ts conventions: finite-number guards, straight <path> segments,
// square viewBox for Paseo's Icon renderer, and no <defs>, gradients, or id attributes.
import type { PluginTheme } from "@getpaseo/plugin";
import type {
  QuotaBarPoint,
  QuotaResetEvent,
  QuotaResetReason,
} from "../shared/contracts/quota.js";
import { roles } from "./scale.js";
import { chartCanvasSide, compactCoord } from "./chart.js";
import { parseRgb, type Rgb } from "./glass.js";
import type { LimitDisplayMode } from "./limits.js";

export const QUOTA_PLOT_HEIGHT = 156;
export const QUOTA_PLOT_TOP = 6;
export const QUOTA_PLOT_BOTTOM = 4;
export const QUOTA_PLOT_INSET_X = 4;
const ESTIMATED_HATCH_PERIOD = 7;
const RESET_LABEL_WIDTH = 36;
const MIN_RESET_LABEL_GAP = 48;
const COMPACT_RESET_PLOT_WIDTH = 400;

export function slotRemainingPct(bar: QuotaBarPoint, slot: QuotaSlot | null | undefined): number | null {
  if (slot && slot.kind !== "empty") return Math.round(slot.remainingPct);
  if (typeof bar.remainingPct === "number" && Number.isFinite(bar.remainingPct)) {
    return Math.round(Math.max(0, Math.min(100, bar.remainingPct)));
  }
  return null;
}

export interface ResetLabelPlacement {
  readonly index: number;
  readonly leftPx?: number;
  readonly leftPct: number;
}

export interface QuotaPoint {
  readonly index: number;
  readonly x: number;
  readonly y: number;
  readonly remainingPct: number;
}

export type QuotaSlot =
  | { readonly kind: "empty"; readonly index: number; readonly x: number }
  | {
      readonly kind: "observed" | "estimated";
      readonly index: number;
      readonly x: number;
      readonly y: number;
      readonly remainingPct: number;
    };

export interface QuotaLineRun {
  readonly points: readonly QuotaPoint[];
  readonly linePath: string;
  readonly areaPath: string;
}

export interface QuotaEstimatedRun extends QuotaLineRun {
  readonly hatchPath: string;
}

export interface QuotaChartGeometry {
  readonly width: number;
  readonly height: number;
  readonly xs: readonly number[];
  readonly values: readonly (number | null)[];
  readonly ys: readonly (number | null)[];
  readonly slots: readonly QuotaSlot[];
  readonly runs: readonly QuotaLineRun[];
  readonly estimatedRuns: readonly QuotaEstimatedRun[];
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

const RESET_REASON_ORDER: readonly QuotaResetReason[] = [
  "scheduled",
  "rebound",
  "credit_redeemed",
];

export interface ResetReasonVisual {
  readonly color: string;
  readonly shortLabel: string;
  readonly legendLabel: string;
}

export function resetReasonVisual(
  reason: QuotaResetReason,
  theme: PluginTheme,
): ResetReasonVisual {
  const role = roles(theme);
  switch (reason) {
    case "scheduled":
      return {
        color: role.muted,
        shortLabel: "Reset",
        legendLabel: "Scheduled reset",
      };
    case "rebound":
      return {
        color: role.success,
        shortLabel: "Bonus",
        legendLabel: "Provider / early reset",
      };
    case "credit_redeemed":
      return {
        color: role.accent,
        shortLabel: "Credit",
        legendLabel: "Reset credit",
      };
    default: {
      const _exhaustive: never = reason;
      return _exhaustive;
    }
  }
}

const RESET_REASON_PRIORITY: Record<QuotaResetReason, number> = {
  scheduled: 1,
  rebound: 2,
  credit_redeemed: 3,
};

function higherPriorityReason(
  current: QuotaResetReason | undefined,
  candidate: QuotaResetReason,
): QuotaResetReason {
  if (!current || RESET_REASON_PRIORITY[candidate] > RESET_REASON_PRIORITY[current]) {
    return candidate;
  }
  return current;
}

function findResetBucketIndex(bars: readonly QuotaBarPoint[], detectedAtMs: number): number {
  for (let i = 0; i < bars.length; i += 1) {
    const bar = bars[i]!;
    const start = finiteMs(bar.bucketStartMs);
    const end = finiteMs(bar.bucketEndMs);
    if (start !== null && end !== null && detectedAtMs >= start && detectedAtMs < end) {
      return i;
    }
  }
  return -1;
}

/**
 * Resolves the dominant `QuotaResetReason` for each reset bucket index, combining both
 * `series.resets` timestamps and `bar.resetReasons`.
 */
export function resetReasonByBucket(
  bars: readonly QuotaBarPoint[],
  resets: readonly QuotaResetEvent[] = [],
): ReadonlyMap<number, QuotaResetReason> {
  const resolved = new Map<number, QuotaResetReason>();
  const record = (idx: number, reason: QuotaResetReason) => {
    resolved.set(idx, higherPriorityReason(resolved.get(idx), reason));
  };

  for (let i = 0; i < bars.length; i += 1) {
    const bar = bars[i]!;
    if (bar.resetReasons.length > 0) {
      for (const reason of bar.resetReasons) record(i, reason);
    } else if (bar.hasReset) {
      record(i, "scheduled");
    }
  }

  for (const reset of resets) {
    const ms = finiteMs(reset.detectedAtMs);
    if (ms === null) continue;
    const idx = findResetBucketIndex(bars, ms);
    if (idx >= 0) record(idx, reset.reason);
  }

  return resolved;
}

/**
 * Returns present reset reasons in canonical order when at least one non-scheduled reset
 * exists in the chart, so standard scheduled-only charts stay uncluttered.
 */
export function presentResetReasons(
  reasonByBucket: ReadonlyMap<number, QuotaResetReason>,
): QuotaResetReason[] {
  const seen = new Set<QuotaResetReason>(reasonByBucket.values());
  if (!seen.has("rebound") && !seen.has("credit_redeemed")) return [];
  return RESET_REASON_ORDER.filter((reason) => seen.has(reason));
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

function resetLabelPosition(
  idx: number,
  count: number,
  mode: "line" | "bar",
  xs: readonly number[],
  plotWidth: number,
): ResetLabelPlacement {
  const rawPct =
    mode === "line" ? (count <= 1 ? 50 : (idx / (count - 1)) * 100) : (idx / count) * 100;
  const leftPct = Math.min(88, Math.max(0, rawPct));
  if (plotWidth <= 0) return { index: idx, leftPct };
  const rawPx = mode === "line" ? (xs[idx] ?? (rawPct / 100) * plotWidth) : (rawPct / 100) * plotWidth;
  const maxLeft = Math.max(0, plotWidth - RESET_LABEL_WIDTH);
  return { index: idx, leftPx: Math.min(maxLeft, Math.max(0, rawPx)), leftPct };
}

function isResetLabelTooClose(prev: ResetLabelPlacement, next: ResetLabelPlacement): boolean {
  if (next.leftPx !== undefined && prev.leftPx !== undefined) {
    return next.leftPx - prev.leftPx < MIN_RESET_LABEL_GAP;
  }
  return next.leftPct - prev.leftPct < 14;
}

/**
 * Selects non-overlapping "Reset" label positions above reset markers.
 * Narrow/mobile plots render at most one label so dense reset lines stay legible;
 * wider plots drop labels closer than 48px to the previous rendered label.
 */
export function resetLabelPlacements(args: {
  readonly resetIndices: readonly number[];
  readonly count: number;
  readonly mode: "line" | "bar";
  readonly xs: readonly number[];
  readonly plotWidth: number;
  readonly compact?: boolean;
}): ResetLabelPlacement[] {
  const { resetIndices, count, mode, xs, plotWidth, compact = false } = args;
  if (resetIndices.length === 0 || count <= 0) return [];

  const singleOnly = compact || (plotWidth > 0 && plotWidth < COMPACT_RESET_PLOT_WIDTH);
  const placements: ResetLabelPlacement[] = [];

  for (const idx of resetIndices) {
    const pos = resetLabelPosition(idx, count, mode, xs, plotWidth);
    if (singleOnly) return [pos];
    const prev = placements[placements.length - 1];
    if (prev && isResetLabelTooClose(prev, pos)) continue;
    placements.push(pos);
  }
  return placements;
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

export function svgCoord(point: { readonly x: number; readonly y: number }): string {
  return `${compactCoord(point.x)},${compactCoord(point.y)}`;
}

export function linePathOf(points: readonly { readonly x: number; readonly y: number }[]): string {
  if (points.length < 2) return "";
  const parts = new Array<string>(points.length);
  for (let i = 0; i < points.length; i += 1) {
    parts[i] = `${i === 0 ? "M" : "L"}${svgCoord(points[i]!)}`;
  }
  return parts.join(" ");
}

export function areaPathOf(
  points: readonly { readonly x: number; readonly y: number }[],
  baselineY: number,
): string {
  if (points.length < 2) return "";
  const first = points[0]!;
  const last = points[points.length - 1]!;
  const by = compactCoord(baselineY);
  return `${linePathOf(points)} L${compactCoord(last.x)},${by} L${compactCoord(first.x)},${by} Z`;
}

/** Clips 45° rising hatch stripes (`x + y = c`) to the trapezoid under segment `p0 -> p1`. */
function appendTrapezoidHatch(
  out: string[],
  p0: QuotaPoint,
  p1: QuotaPoint,
  baselineY: number,
): void {
  const dx = p1.x - p0.x;
  if (dx <= 1e-6) return;
  const slope = (p1.y - p0.y) / dx;
  const denom = 1 + slope;
  const minC = p0.x + Math.min(p0.y, p1.y);
  const maxC = p1.x + baselineY;
  const firstC = Math.ceil(minC / ESTIMATED_HATCH_PERIOD) * ESTIMATED_HATCH_PERIOD;

  for (let c = firstC; c <= maxC; c += ESTIMATED_HATCH_PERIOD) {
    let xLow = Math.max(p0.x, c - baselineY);
    let xHigh = p1.x;
    if (denom > 1e-6) {
      xHigh = Math.min(xHigh, (c - p0.y + slope * p0.x) / denom);
    } else if (denom < -1e-6) {
      xLow = Math.max(xLow, (c - p0.y + slope * p0.x) / denom);
    } else if (c < p0.x + p0.y) {
      continue;
    }
    if (xHigh - xLow > 0.25) {
      const yLow = c - xLow;
      const yHigh = c - xHigh;
      out.push(`M${compactCoord(xLow)},${compactCoord(yLow)} L${compactCoord(xHigh)},${compactCoord(yHigh)}`);
    }
  }
}

function diagonalHatchPathOf(points: readonly QuotaPoint[], baselineY: number): string {
  if (points.length < 2) return "";
  const segments: string[] = [];
  for (let i = 0; i < points.length - 1; i += 1) {
    appendTrapezoidHatch(segments, points[i]!, points[i + 1]!, baselineY);
  }
  return segments.join(" ");
}

function lastObservedIndexOf(values: readonly (number | null)[]): number {
  for (let i = values.length - 1; i >= 0; i -= 1) {
    if (values[i] !== null) return i;
  }
  return -1;
}

function isPastScheduledReset(
  bar: QuotaBarPoint,
  index: number,
  lastObservedIndex: number,
  nextResetAtMs: number | null,
): boolean {
  if (lastObservedIndex < 0 || index <= lastObservedIndex || nextResetAtMs === null) return false;
  const startMs = finiteMs(bar.bucketStartMs);
  return startMs !== null && startMs >= nextResetAtMs;
}

function isResetBucket(
  bars: readonly QuotaBarPoint[],
  index: number,
  resetTimes: readonly number[],
): boolean {
  const bar = bars[index]!;
  if (index > 0) return hasResetBoundaryBetween(bars[index - 1]!, bar, resetTimes);
  if (bar.hasReset) return true;
  const start = finiteMs(bar.bucketStartMs);
  const end = finiteMs(bar.bucketEndMs);
  return start !== null && end !== null && resetTimes.some((ms) => ms >= start && ms < end);
}

function buildQuotaSlots(
  bars: readonly QuotaBarPoint[],
  values: readonly (number | null)[],
  xs: readonly number[],
  toY: (pct: number) => number,
  resetTimes: readonly number[],
  nextResetAtMs: number | null,
): QuotaSlot[] {
  const lastObservedIndex = lastObservedIndexOf(values);
  const safeNextReset = finiteMs(nextResetAtMs);
  const slots: QuotaSlot[] = [];
  let carriedPct: number | null = null;

  for (let i = 0; i < bars.length; i += 1) {
    if (isResetBucket(bars, i, resetTimes)) {
      // A confirmed reset restores remaining quota to 100% until the next observed drop.
      carriedPct = i <= lastObservedIndex ? 100 : null;
    }
    const raw = values[i]!;
    if (raw !== null) {
      carriedPct = raw;
      slots.push({ kind: "observed", index: i, x: xs[i]!, y: toY(raw), remainingPct: raw });
      continue;
    }
    if (
      carriedPct !== null &&
      !isPastScheduledReset(bars[i]!, i, lastObservedIndex, safeNextReset)
    ) {
      slots.push({
        kind: "estimated",
        index: i,
        x: xs[i]!,
        y: toY(carriedPct),
        remainingPct: carriedPct,
      });
      continue;
    }
    carriedPct = null;
    slots.push({ kind: "empty", index: i, x: xs[i]! });
  }
  return slots;
}

function observedAnchor(
  bars: readonly QuotaBarPoint[],
  slots: readonly QuotaSlot[],
  anchorIndex: number,
  adjacentIndex: number,
  resetTimes: readonly number[],
): QuotaPoint | null {
  const slot = slots[anchorIndex];
  if (!slot || slot.kind !== "observed") return null;
  const from = Math.min(anchorIndex, adjacentIndex);
  const to = Math.max(anchorIndex, adjacentIndex);
  if (hasResetBoundaryBetween(bars[from]!, bars[to]!, resetTimes)) return null;
  return { index: slot.index, x: slot.x, y: slot.y, remainingPct: slot.remainingPct };
}

function buildEstimatedRun(
  bars: readonly QuotaBarPoint[],
  slots: readonly QuotaSlot[],
  start: number,
  end: number,
  resetTimes: readonly number[],
  baselineY: number,
): QuotaEstimatedRun | null {
  const points: QuotaPoint[] = [];
  const left = observedAnchor(bars, slots, start - 1, start, resetTimes);
  if (left) points.push(left);
  for (let k = start; k <= end; k += 1) {
    const slot = slots[k]!;
    if (slot.kind !== "empty") {
      points.push({ index: slot.index, x: slot.x, y: slot.y, remainingPct: slot.remainingPct });
    }
  }
  const right = observedAnchor(bars, slots, end + 1, end, resetTimes);
  if (right) {
    points.push(right);
  } else if (
    end + 1 < bars.length &&
    points.length > 0 &&
    hasResetBoundaryBetween(bars[end]!, bars[end + 1]!, resetTimes)
  ) {
    // Extend horizontally to the reset boundary so the hatched area meets the Reset line flush.
    const last = points[points.length - 1]!;
    points.push({
      index: end + 1,
      x: slots[end + 1]!.x,
      y: last.y,
      remainingPct: last.remainingPct,
    });
  }
  if (points.length < 2) return null;
  return {
    points,
    linePath: linePathOf(points),
    areaPath: areaPathOf(points, baselineY),
    hatchPath: diagonalHatchPathOf(points, baselineY),
  };
}

function collectEstimatedRuns(
  bars: readonly QuotaBarPoint[],
  slots: readonly QuotaSlot[],
  resetTimes: readonly number[],
  baselineY: number,
): QuotaEstimatedRun[] {
  const runs: QuotaEstimatedRun[] = [];
  let i = 0;
  while (i < slots.length) {
    if (slots[i]!.kind !== "estimated") {
      i += 1;
      continue;
    }
    const start = i;
    while (
      i + 1 < slots.length &&
      slots[i + 1]!.kind === "estimated" &&
      !hasResetBoundaryBetween(bars[i]!, bars[i + 1]!, resetTimes)
    ) {
      i += 1;
    }
    const run = buildEstimatedRun(bars, slots, start, i, resetTimes, baselineY);
    if (run) runs.push(run);
    i += 1;
  }
  return runs;
}

function collectObservedRuns(
  bars: readonly QuotaBarPoint[],
  values: readonly (number | null)[],
  xs: readonly number[],
  ys: readonly (number | null)[],
  resetTimes: readonly number[],
  baselineY: number,
): { readonly runs: readonly QuotaLineRun[]; readonly isolatedPoints: readonly QuotaPoint[] } {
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

  for (let i = 0; i < bars.length; i += 1) {
    const val = values[i]!;
    if (current.length > 0 && hasResetBoundaryBetween(bars[i - 1]!, bars[i]!, resetTimes)) {
      // Carry the pre-reset level horizontally right up to the vertical Reset line so there is no gap.
      const last = current[current.length - 1]!;
      current.push({ index: i, x: xs[i]!, y: last.y, remainingPct: last.remainingPct });
      flush();
    }
    if (val === null) {
      flush();
      continue;
    }
    current.push({ index: i, x: xs[i]!, y: ys[i]!, remainingPct: val });
  }
  flush();
  return { runs, isolatedPoints };
}

/**
 * Computes line/area geometry for a 0–100% quota history series.
 * Solid runs cover consecutive observed buckets; quiet gaps within the same reset cycle
 * are carried forward into `slots` and `estimatedRuns` (dashed + diagonal hatch), while
 * reset boundaries always break both observed and estimated runs.
 */
export function quotaChartGeometry(
  bars: readonly QuotaBarPoint[],
  resets: readonly QuotaResetEvent[],
  width: number,
  height: number = QUOTA_PLOT_HEIGHT,
  nextResetAtMs: number | null = null,
  displayMode: LimitDisplayMode = "remaining",
): QuotaChartGeometry {
  const safeWidth = Number.isFinite(width) && width > 0 ? width : 0;
  const safeHeight = Number.isFinite(height) && height > 0 ? height : QUOTA_PLOT_HEIGHT;
  const drawableHeight = Math.max(1, safeHeight - QUOTA_PLOT_TOP - QUOTA_PLOT_BOTTOM);
  const baselineY = safeHeight - QUOTA_PLOT_BOTTOM;
  const toY = (pct: number) => {
    const shownPct = displayMode === "used" ? 100 - pct : pct;
    return QUOTA_PLOT_TOP + (1 - shownPct / 100) * drawableHeight;
  };

  const resetTimes = collectResetTimes(resets);
  const resetIndices = resetMarkerIndices(bars, resets);

  const count = bars.length;
  const insetX = safeWidth > QUOTA_PLOT_INSET_X * 2 ? QUOTA_PLOT_INSET_X : 0;
  const drawableWidth = Math.max(0, safeWidth - insetX * 2);
  const stepX = count < 2 ? 0 : drawableWidth / (count - 1);
  const xs = bars.map((_, index) => (count === 1 ? safeWidth / 2 : insetX + index * stepX));
  const values = bars.map((bar) => finitePct(bar.remainingPct));
  const ys = values.map((val) => (val === null ? null : toY(val)));
  const slots = buildQuotaSlots(bars, values, xs, toY, resetTimes, nextResetAtMs);
  const { runs, isolatedPoints } = collectObservedRuns(
    bars,
    values,
    xs,
    ys,
    resetTimes,
    baselineY,
  );
  const estimatedRuns = collectEstimatedRuns(bars, slots, resetTimes, baselineY);

  return {
    width: safeWidth,
    height: safeHeight,
    xs,
    values,
    ys,
    slots,
    runs,
    estimatedRuns,
    isolatedPoints,
    resetIndices,
  };
}

export interface QuotaSvgLayer {
  readonly geometry: QuotaChartGeometry;
  readonly strokeColor: string;
  readonly showArea?: boolean;
}

function layerPrimitives(layer: QuotaSvgLayer): string[] {
  const { geometry, strokeColor, showArea = true } = layer;
  const areas = showArea
    ? geometry.runs.map(
        (run) => `<path d="${run.areaPath}" fill="${strokeColor}" fill-opacity="0.12"/>`,
      )
    : [];
  const estimatedAreas = showArea
    ? geometry.estimatedRuns.map(
        (run) => `<path d="${run.areaPath}" fill="${strokeColor}" fill-opacity="0.05"/>`,
      )
    : [];
  const estimatedHatches = showArea
    ? geometry.estimatedRuns
        .filter((run) => run.hatchPath.length > 0)
        .map(
          (run) =>
            `<path d="${run.hatchPath}" fill="none" stroke="${strokeColor}" stroke-width="1" stroke-opacity="0.22"/>`,
        )
    : [];
  const estimatedLines = geometry.estimatedRuns.map(
    (run) =>
      `<path d="${run.linePath}" fill="none" stroke="${strokeColor}" stroke-width="1.75" stroke-dasharray="4 4" stroke-opacity="0.7" stroke-linejoin="round" stroke-linecap="round"/>`,
  );
  const lines = geometry.runs.map(
    (run) =>
      `<path d="${run.linePath}" fill="none" stroke="${strokeColor}" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>`,
  );
  const dots = geometry.isolatedPoints.map(
    (pt) => `<circle cx="${compactCoord(pt.x)}" cy="${compactCoord(pt.y)}" r="2.5" fill="${strokeColor}"/>`,
  );
  return [...areas, ...estimatedAreas, ...estimatedHatches, ...estimatedLines, ...lines, ...dots];
}

/** Builds a square-viewBox SVG containing only straight `<path>` and `<circle>` primitives. */
export function quotaChartSvg(geometry: QuotaChartGeometry, strokeColor: string): string {
  const side = Math.max(1, chartCanvasSide(geometry));
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${side} ${side}">${layerPrimitives({ geometry, strokeColor }).join("")}</svg>`;
}

/** Composes multiple quota line series onto one shared square-viewBox SVG. */
export function quotaMultiChartSvg(
  layers: readonly QuotaSvgLayer[],
  width: number,
  height: number = QUOTA_PLOT_HEIGHT,
): string {
  const side = Math.max(1, chartCanvasSide({ width, height }));
  const primitives = layers.flatMap((layer) => layerPrimitives(layer));
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${side} ${side}">${primitives.join("")}</svg>`;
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
