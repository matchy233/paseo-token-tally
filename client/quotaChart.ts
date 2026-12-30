// Geometry and SVG of a 0–100% quota history plot: straight paths and circles only, because
// Paseo's Icon accepts no <defs>, gradients or id attributes.
import type { PluginTheme } from "@getpaseo/plugin";
import type {
  QuotaBarPoint,
  QuotaResetEvent,
  QuotaResetReason,
} from "../shared/contracts/quota.js";
import {
  chartCanvasSide,
  type ChartStyle,
  linePathOf,
  type Point,
  ROUND_ENDS,
  svgArea,
  svgCanvas,
  svgDot,
  svgLine,
} from "./chart.js";
import { parseRgb, type Rgb } from "./glass.js";
import type { LimitDisplayMode } from "./limits.js";
import { areaPathOf, finitePct, namedReasons, plotFrame, strongestReason } from "./quotaPlot.js";
import { roles } from "./scale.js";

export { linePathOf, svgCoord } from "./chart.js";
export { areaPathOf, QUOTA_PLOT_BOTTOM, QUOTA_PLOT_INSET_X, QUOTA_PLOT_TOP } from "./quotaPlot.js";

export const QUOTA_PLOT_HEIGHT = 156;
const ESTIMATED_HATCH_PERIOD = 7;
const RESET_LABEL_WIDTH = 36;
const MIN_RESET_LABEL_GAP = 48;
const COMPACT_RESET_PLOT_WIDTH = 400;

export interface ResetLabelPlacement {
  readonly index: number;
  readonly leftPx?: number;
  readonly leftPct: number;
}

export interface QuotaPoint extends Point {
  readonly index: number;
  readonly remainingPct: number;
}

export type QuotaSlot =
  | { readonly kind: "empty"; readonly index: number; readonly x: number }
  | ({ readonly kind: "observed" | "estimated" } & QuotaPoint);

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

export function slotRemainingPct(
  bar: QuotaBarPoint,
  slot: QuotaSlot | null | undefined,
): number | null {
  const pct = slot && slot.kind !== "empty" ? slot.remainingPct : finitePct(bar.remainingPct);
  return pct === null ? null : Math.round(pct);
}

export interface ResetReasonVisual {
  readonly color: string;
  readonly shortLabel: string;
  readonly legendLabel: string;
}

export function resetReasonVisual(reason: QuotaResetReason, theme: PluginTheme): ResetReasonVisual {
  const { muted, success, accent } = roles(theme);
  return {
    scheduled: { color: muted, shortLabel: "Reset", legendLabel: "Scheduled reset" },
    rebound: { color: success, shortLabel: "Bonus", legendLabel: "Provider / early reset" },
    credit_redeemed: { color: accent, shortLabel: "Credit", legendLabel: "Reset credit" },
  }[reason];
}

const inBucket = (bar: QuotaBarPoint, ms: number) =>
  ms >= bar.bucketStartMs && ms < bar.bucketEndMs;

/** The reset reason of each bucket that has one, from its own reasons and the events in it. */
export function resetReasonByBucket(
  bars: readonly QuotaBarPoint[],
  resets: readonly QuotaResetEvent[] = [],
): ReadonlyMap<number, QuotaResetReason> {
  const found = bars.map((bar) => new Set(namedReasons(bar)));
  for (const { detectedAtMs, reason } of resets) {
    found[bars.findIndex((bar) => inBucket(bar, detectedAtMs))]?.add(reason);
  }
  return new Map(
    found.flatMap((reasons, index) => {
      const reason = strongestReason(reasons);
      return reason ? [[index, reason] as const] : [];
    }),
  );
}

/** Empty when every reset was a scheduled one, so ordinary charts need no legend. */
export function presentResetReasons(
  reasonByBucket: ReadonlyMap<number, QuotaResetReason>,
): QuotaResetReason[] {
  const seen = new Set(reasonByBucket.values());
  const reasons = (["scheduled", "rebound", "credit_redeemed"] as const).filter((reason) =>
    seen.has(reason),
  );
  return reasons.some((reason) => reason !== "scheduled") ? reasons : [];
}

export function resetMarkerIndices(
  bars: readonly QuotaBarPoint[],
  resets: readonly QuotaResetEvent[] = [],
): number[] {
  return bars.flatMap((bar, index) =>
    bar.hasReset || resets.some(({ detectedAtMs }) => inBucket(bar, detectedAtMs)) ? [index] : [],
  );
}

/**
 * "Reset" labels above the reset lines that do not overlap. Narrow plots get the first one only,
 * so dense reset lines stay legible.
 */
export function resetLabelPlacements({
  resetIndices,
  count,
  mode,
  xs,
  plotWidth,
  compact = false,
}: {
  readonly resetIndices: readonly number[];
  readonly count: number;
  readonly mode: ChartStyle;
  readonly xs: readonly number[];
  readonly plotWidth: number;
  readonly compact?: boolean;
}): ResetLabelPlacement[] {
  if (count <= 0) return [];
  const labels = resetIndices.map((index): ResetLabelPlacement => {
    const pct =
      mode === "bar" ? (index / count) * 100 : count <= 1 ? 50 : (index / (count - 1)) * 100;
    const leftPct = Math.min(88, Math.max(0, pct));
    if (plotWidth <= 0) return { index, leftPct };
    const px = (mode === "line" ? xs[index] : undefined) ?? (pct / 100) * plotWidth;
    const room = Math.max(0, plotWidth - RESET_LABEL_WIDTH);
    return { index, leftPx: Math.min(room, Math.max(0, px)), leftPct };
  });
  if (compact || (plotWidth > 0 && plotWidth < COMPACT_RESET_PLOT_WIDTH)) return labels.slice(0, 1);
  const placed: ResetLabelPlacement[] = [];
  for (const label of labels) {
    const last = placed.at(-1);
    const tooClose =
      last &&
      (label.leftPx === undefined || last.leftPx === undefined
        ? label.leftPct - last.leftPct < 14
        : label.leftPx - last.leftPx < MIN_RESET_LABEL_GAP);
    if (!tooClose) placed.push(label);
  }
  return placed;
}

/** 45° rising stripes (`x + y = c`) clipped to the area between a line and the baseline. */
function hatchPathOf(points: readonly QuotaPoint[], baselineY: number): string {
  const stripes = points.slice(1).flatMap((to, index) => {
    const from = points[index]!;
    const dx = to.x - from.x;
    if (dx <= 1e-6) return [];
    const slope = (to.y - from.y) / dx;
    const steepness = 1 + slope;
    const first = Math.ceil((from.x + Math.min(from.y, to.y)) / ESTIMATED_HATCH_PERIOD);
    const found: string[] = [];
    for (
      let c = first * ESTIMATED_HATCH_PERIOD;
      c <= to.x + baselineY;
      c += ESTIMATED_HATCH_PERIOD
    ) {
      const crossing = (c - from.y + slope * from.x) / steepness;
      let low = Math.max(from.x, c - baselineY);
      let high = to.x;
      if (steepness > 1e-6) high = Math.min(high, crossing);
      else if (steepness < -1e-6) low = Math.max(low, crossing);
      else if (c < from.x + from.y) continue;
      if (high - low > 0.25) {
        found.push(
          linePathOf([
            { x: low, y: c - low },
            { x: high, y: c - high },
          ]),
        );
      }
    }
    return found;
  });
  return stripes.join(" ");
}

/** Whether a new quota cycle begins between the bucket before and the end of each bucket. */
function cycleStarts(
  bars: readonly QuotaBarPoint[],
  resets: readonly QuotaResetEvent[],
): boolean[] {
  return bars.map((bar, index) => {
    const from = Math.min(bars[index - 1]?.bucketEndMs ?? bar.bucketStartMs, bar.bucketStartMs);
    return (
      bar.hasReset ||
      resets.some(({ detectedAtMs }) => detectedAtMs >= from && detectedAtMs < bar.bucketEndMs)
    );
  });
}

const pointOf = ({ index, x, y, remainingPct }: QuotaPoint): QuotaPoint => ({
  index,
  x,
  y,
  remainingPct,
});

/**
 * Line and area geometry of a quota series. Solid runs cover consecutive observed buckets. A quiet
 * gap within a cycle carries the last value on as an estimate; a reset ends every run.
 */
export function quotaChartGeometry(
  bars: readonly QuotaBarPoint[],
  resets: readonly QuotaResetEvent[],
  width: number,
  height: number = QUOTA_PLOT_HEIGHT,
  nextResetAtMs: number | null = null,
  displayMode: LimitDisplayMode = "remaining",
): QuotaChartGeometry {
  const frame = plotFrame(width, height, QUOTA_PLOT_HEIGHT, displayMode);
  const { toY, baselineY } = frame;
  const step = frame.drawableWidth / (bars.length - 1);
  const xs = bars.map((_, index) =>
    bars.length === 1 ? frame.width / 2 : frame.insetX + index * step,
  );
  const values = bars.map((bar) => finitePct(bar.remainingPct));
  const starts = cycleStarts(bars, resets);
  const lastObserved = values.reduce<number>(
    (last, value, index) => (value === null ? last : index),
    -1,
  );

  let carried: number | null = null;
  const slots = bars.map((bar, index): QuotaSlot => {
    const observed = values[index]!;
    // A confirmed reset restores the quota to 100% until the next observed drop.
    if (starts[index]) carried = index <= lastObserved ? 100 : null;
    if (observed !== null) carried = observed;
    else if (index > lastObserved && nextResetAtMs !== null && bar.bucketStartMs >= nextResetAtMs) {
      carried = null;
    }
    const x = xs[index]!;
    if (carried === null) return { kind: "empty", index, x };
    const kind = observed === null ? "estimated" : "observed";
    return { kind, index, x, y: toY(carried), remainingPct: carried };
  });

  const runs: QuotaLineRun[] = [];
  const estimatedRuns: QuotaEstimatedRun[] = [];
  const isolatedPoints: QuotaPoint[] = [];
  /** The observed neighbor an estimate continues from or leads to. */
  const anchor = (index: number, boundary: number): QuotaPoint[] => {
    const slot = slots[index];
    return slot?.kind === "observed" && !starts[boundary] ? [pointOf(slot)] : [];
  };
  for (let from = 0, to = 0; from < slots.length; from = to + 1) {
    const { kind } = slots[from]!;
    to = from;
    while (slots[to + 1]?.kind === kind && !starts[to + 1]) to += 1;
    if (kind === "empty") continue;
    const points = slots
      .slice(from, to + 1)
      .flatMap((slot) => (slot.kind === "empty" ? [] : [pointOf(slot)]));
    // Continue level up to the reset line, so the run meets it without a gap.
    if (starts[to + 1]) points.push({ ...points.at(-1)!, index: to + 1, x: xs[to + 1]! });
    if (kind === "estimated") {
      points.unshift(...anchor(from - 1, from));
      points.push(...anchor(to + 1, to + 1));
    }
    const run = { points, linePath: linePathOf(points), areaPath: areaPathOf(points, baselineY) };
    if (points.length > 1 && kind === "observed") runs.push(run);
    else if (points.length > 1)
      estimatedRuns.push({ ...run, hatchPath: hatchPathOf(points, baselineY) });
    else if (kind === "observed") isolatedPoints.push(points[0]!);
  }

  return {
    width: frame.width,
    height: frame.height,
    xs,
    values,
    ys: values.map((value) => (value === null ? null : toY(value))),
    slots,
    runs,
    estimatedRuns,
    isolatedPoints,
    resetIndices: resetMarkerIndices(bars, resets),
  };
}

export interface QuotaSvgLayer {
  readonly geometry: QuotaChartGeometry;
  readonly strokeColor: string;
  readonly showArea?: boolean;
}

function layerShapes({ geometry, strokeColor: color, showArea = true }: QuotaSvgLayer): string {
  const { runs, estimatedRuns, isolatedPoints } = geometry;
  const estimate = ` stroke-dasharray="4 4" stroke-opacity="0.7"${ROUND_ENDS}`;
  return [
    ...(showArea
      ? [
          ...runs.map(({ areaPath }) => svgArea(areaPath, color, 0.12)),
          ...estimatedRuns.map(({ areaPath }) => svgArea(areaPath, color, 0.05)),
          ...estimatedRuns.map(
            ({ hatchPath }) => hatchPath && svgLine(hatchPath, color, 1, ' stroke-opacity="0.22"'),
          ),
        ]
      : []),
    ...estimatedRuns.map(({ linePath }) => svgLine(linePath, color, 1.75, estimate)),
    ...runs.map(({ linePath }) => svgLine(linePath, color, 2, ROUND_ENDS)),
    ...isolatedPoints.map((point) => svgDot(point, 2.5, color)),
  ].join("");
}

export function quotaChartSvg(geometry: QuotaChartGeometry, strokeColor: string): string {
  return quotaMultiChartSvg([{ geometry, strokeColor }], geometry.width, geometry.height);
}

/** Several quota series on one plot. */
export function quotaMultiChartSvg(
  layers: readonly QuotaSvgLayer[],
  width: number,
  height: number = QUOTA_PLOT_HEIGHT,
): string {
  return svgCanvas(chartCanvasSide({ width, height }), layers.map(layerShapes).join(""));
}

function relativeLuminance(color: Rgb): number {
  const [r = 0, g = 0, b = 0] = color.map((value) => {
    const share = value / 255;
    return share <= 0.03928 ? share / 12.92 : ((share + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function contrastRatio(foreground: string, background: string): number | null {
  const front = parseRgb(foreground);
  const back = parseRgb(background);
  if (!front || !back) return null;
  const light = [relativeLuminance(front) + 0.05, relativeLuminance(back) + 0.05];
  return Math.max(...light) / Math.min(...light);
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
  const from = parseRgb(color)!;
  const to = parseRgb(foreground);
  if (!to) return foreground;
  for (let step = 1; step <= 10; step += 1) {
    const channels = from.map((value, index) =>
      Math.min(255, Math.round(value + (to[index]! - value) * (step / 10))),
    );
    const candidate = `#${channels.map((value) => value.toString(16).padStart(2, "0")).join("")}`;
    if (contrastRatio(candidate, surface)! >= minRatio) return candidate;
  }
  return foreground;
}
