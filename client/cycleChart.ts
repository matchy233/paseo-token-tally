// Pure geometry and SVG renderer for single-cycle burndown/burn-up charts (with Pace diagonal,
// runs-out/headroom projection, and per-bar Pace ticks) plus multi-cycle Pace sawtooth overlays.
import type { QuotaBarPoint, QuotaResetEvent, QuotaResetReason } from "../shared/contracts/quota.js";
import { chartCanvasSide, compactCoord } from "./chart.js";
import {
  limitDisplayPercent,
  memberCycleBounds,
  memberProjectedRemainingAtReset,
  memberRunsOutInMs,
  remainingPercent,
  type CycleBounds,
  type LimitDisplayMode,
  type LimitPoolMember,
} from "./limits.js";
import {
  areaPathOf,
  linePathOf,
  QUOTA_PLOT_BOTTOM,
  QUOTA_PLOT_INSET_X,
  QUOTA_PLOT_TOP,
  svgCoord,
} from "./quotaChart.js";

const MINUTE_MS = 60 * 1000;
const HOUR_MS = 60 * MINUTE_MS;
const SHORT_CYCLE_MAX_MS = 12 * HOUR_MS;
const SHORT_GAP_THRESHOLD_MS = 35 * MINUTE_MS;
const LONG_GAP_THRESHOLD_MS = 6.5 * HOUR_MS;
const PACE_WARNING_DELTA_PCT = 5;

export interface CyclePoint {
  readonly timeMs: number;
  readonly x: number;
  readonly y: number;
  readonly remainingPct: number;
}

export interface CycleLineRun {
  readonly points: readonly CyclePoint[];
  readonly linePath: string;
  readonly areaPath: string;
}

export interface CycleGapSegment {
  readonly from: CyclePoint;
  readonly to: CyclePoint;
  readonly linePath: string;
}

export interface CycleReboundMarker {
  readonly x: number;
  readonly y: number;
  readonly timeMs: number;
  readonly reason: QuotaResetEvent["reason"];
}

export type CycleProjection =
  | {
      readonly kind: "runs_out";
      readonly x0: number;
      readonly y0: number;
      readonly x1: number;
      readonly y1: number;
      readonly atMs: number;
      readonly runsOutInMs: number;
      readonly linePath: string;
    }
  | {
      readonly kind: "headroom";
      readonly x0: number;
      readonly y0: number;
      readonly x1: number;
      readonly y1: number;
      readonly projectedRemainingPct: number;
      readonly linePath: string;
    };

export interface CycleBarSlot {
  readonly index: number;
  readonly startMs: number;
  readonly endMs: number;
  readonly x: number;
  readonly isFuture: boolean;
  readonly remainingPct: number | null;
  readonly projectedRemainingPct: number | null;
  readonly estimated: boolean;
  readonly paceRemainingPct: number;
  readonly aheadOfPace: boolean;
  readonly hasReset: boolean;
  readonly resetReason: QuotaResetReason | null;
}

export interface CycleChartGeometry {
  readonly bounds: CycleBounds;
  readonly nowMs: number;
  readonly width: number;
  readonly height: number;
  readonly displayMode: LimitDisplayMode;
  readonly nowX: number;
  readonly nowY: number;
  readonly paceNowY: number;
  readonly liveRemainingPct: number;
  readonly paceNowRemainingPct: number;
  /** Positive means ahead of pace (burning faster than even pace); negative means headroom. */
  readonly aheadOfPacePct: number;
  readonly paceLinePath: string;
  readonly observedRuns: readonly CycleLineRun[];
  readonly gapSegments: readonly CycleGapSegment[];
  readonly isolatedPoints: readonly CyclePoint[];
  readonly reboundMarkers: readonly CycleReboundMarker[];
  readonly projection: CycleProjection | null;
  readonly slots: readonly CycleBarSlot[];
}

export interface CycleSvgColors {
  readonly series: string;
  readonly foreground: string;
  readonly warning: string;
  readonly surface: string;
  readonly bonus?: string;
  readonly credit?: string;
}

function clampPct(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(100, value));
}

function coord(x: number, y: number): string {
  return svgCoord({ x, y });
}

function paceRemainingAt(timeMs: number, bounds: CycleBounds): number {
  const clamped = Math.max(bounds.startMs, Math.min(bounds.endMs, timeMs));
  const remainingFraction = (bounds.endMs - clamped) / bounds.durationMs;
  return clampPct(remainingFraction * 100);
}

function chooseSlotDurationMs(durationMs: number): number {
  if (durationMs <= 6 * HOUR_MS) return 10 * MINUTE_MS;
  if (durationMs <= SHORT_CYCLE_MAX_MS) return 20 * MINUTE_MS;
  if (durationMs <= 2 * 24 * HOUR_MS) return HOUR_MS;
  if (durationMs <= 10 * 24 * HOUR_MS) return 4 * HOUR_MS;
  return 12 * HOUR_MS;
}

interface RawSample {
  readonly timeMs: number;
  readonly remainingPct: number;
}

function collectCycleSamples(
  bars: readonly QuotaBarPoint[],
  bounds: CycleBounds,
  nowMs: number,
  liveRemainingPct: number,
): RawSample[] {
  const samples: RawSample[] = [];
  for (const bar of bars) {
    if (typeof bar.remainingPct !== "number" || !Number.isFinite(bar.remainingPct)) continue;
    if (bar.bucketEndMs <= bounds.startMs || bar.bucketStartMs > nowMs) continue;
    // Plot at bucket end (clamped to now) because each bucket stores its last snapshot.
    const timeMs = Math.max(bounds.startMs, Math.min(bar.bucketEndMs, nowMs));
    const remainingPct = clampPct(bar.remainingPct);
    const prev = samples[samples.length - 1];
    if (prev && Math.abs(prev.timeMs - timeMs) < 1000) {
      samples[samples.length - 1] = { timeMs, remainingPct };
    } else {
      samples.push({ timeMs, remainingPct });
    }
  }

  const last = samples[samples.length - 1];
  if (!last || nowMs - last.timeMs >= 1000) {
    samples.push({ timeMs: nowMs, remainingPct: liveRemainingPct });
  } else {
    samples[samples.length - 1] = { timeMs: nowMs, remainingPct: liveRemainingPct };
  }
  return samples;
}

function findMidCycleRebounds(
  resets: readonly QuotaResetEvent[],
  bounds: CycleBounds,
  nowMs: number,
): readonly QuotaResetEvent[] {
  return resets.filter(
    (event) =>
      event.detectedAtMs > bounds.startMs + MINUTE_MS &&
      event.detectedAtMs <= nowMs &&
      (event.reason === "credit_redeemed" || event.reason === "rebound"),
  );
}

function splitObservedCurves(
  samples: readonly RawSample[],
  rebounds: readonly QuotaResetEvent[],
  gapThresholdMs: number,
  toX: (ms: number) => number,
  toY: (remainingPct: number) => number,
  baselineY: number,
): {
  readonly observedRuns: readonly CycleLineRun[];
  readonly gapSegments: readonly CycleGapSegment[];
  readonly isolatedPoints: readonly CyclePoint[];
  readonly reboundMarkers: readonly CycleReboundMarker[];
} {
  const observedRuns: CycleLineRun[] = [];
  const gapSegments: CycleGapSegment[] = [];
  const isolatedPoints: CyclePoint[] = [];
  const reboundMarkers: CycleReboundMarker[] = [];

  const toPoint = (s: RawSample): CyclePoint => ({
    timeMs: s.timeMs,
    x: toX(s.timeMs),
    y: toY(s.remainingPct),
    remainingPct: s.remainingPct,
  });

  let current: CyclePoint[] = [];
  const flush = () => {
    if (current.length === 1) isolatedPoints.push(current[0]!);
    else if (current.length >= 2) {
      observedRuns.push({
        points: current,
        linePath: linePathOf(current),
        areaPath: areaPathOf(current, baselineY),
      });
    }
    current = [];
  };

  for (let i = 0; i < samples.length; i += 1) {
    const sample = samples[i]!;
    const pt = toPoint(sample);
    const prev = current[current.length - 1];
    if (!prev) {
      current.push(pt);
      continue;
    }

    const rebound = rebounds.find(
      (event) => event.detectedAtMs > prev.timeMs && event.detectedAtMs <= pt.timeMs,
    );
    if (rebound) {
      const stepX = toX(rebound.detectedAtMs);
      current.push({
        timeMs: rebound.detectedAtMs,
        x: stepX,
        y: prev.y,
        remainingPct: prev.remainingPct,
      });
      current.push({
        timeMs: rebound.detectedAtMs,
        x: stepX,
        y: pt.y,
        remainingPct: pt.remainingPct,
      });
      reboundMarkers.push({
        x: stepX,
        y: pt.y,
        timeMs: rebound.detectedAtMs,
        reason: rebound.reason,
      });
      if (pt.timeMs - rebound.detectedAtMs > gapThresholdMs) {
        flush();
        gapSegments.push({
          from: { timeMs: rebound.detectedAtMs, x: stepX, y: pt.y, remainingPct: pt.remainingPct },
          to: pt,
          linePath: `M${coord(stepX, pt.y)} L${coord(pt.x, pt.y)}`,
        });
        current.push(pt);
      } else {
        current.push(pt);
      }
      continue;
    }

    if (pt.timeMs - prev.timeMs > gapThresholdMs) {
      flush();
      gapSegments.push({
        from: prev,
        to: pt,
        linePath: `M${coord(prev.x, prev.y)} L${coord(pt.x, pt.y)}`,
      });
      current.push(pt);
      continue;
    }

    current.push(pt);
  }
  flush();

  return { observedRuns, gapSegments, isolatedPoints, reboundMarkers };
}

function projectedRemainingAt(
  timeMs: number,
  bounds: CycleBounds,
  nowMs: number,
  liveRemainingPct: number,
  projection: CycleProjection | null,
): number | null {
  if (!projection) return null;
  if (projection.kind === "runs_out") {
    if (timeMs >= projection.atMs) return 0;
    const span = Math.max(1, projection.atMs - nowMs);
    const frac = Math.max(0, Math.min(1, (timeMs - nowMs) / span));
    return clampPct(liveRemainingPct * (1 - frac));
  }
  const span = Math.max(1, bounds.endMs - nowMs);
  const frac = Math.max(0, Math.min(1, (timeMs - nowMs) / span));
  return clampPct(liveRemainingPct + (projection.projectedRemainingPct - liveRemainingPct) * frac);
}

function buildCycleSlots(
  bars: readonly QuotaBarPoint[],
  rebounds: readonly QuotaResetEvent[],
  bounds: CycleBounds,
  nowMs: number,
  liveRemainingPct: number,
  projection: CycleProjection | null,
  toX: (ms: number) => number,
): CycleBarSlot[] {
  const stepMs = chooseSlotDurationMs(bounds.durationMs);
  const count = Math.max(1, Math.ceil(bounds.durationMs / stepMs));
  const slots = new Array<CycleBarSlot>(count);
  let carriedPct: number | null = null;
  let barCursor = 0;

  for (let i = 0; i < count; i += 1) {
    const startMs = bounds.startMs + i * stepMs;
    const endMs = Math.min(bounds.endMs, startMs + stepMs);
    const isFuture = startMs > nowMs;
    const isCurrent = !isFuture && (nowMs < endMs || i === count - 1);
    const paceRemaining = paceRemainingAt(endMs, bounds);

    let remainingPct: number | null = null;
    let projectedRemainingPct: number | null = null;
    let estimated = false;
    let hasReset = false;
    let resetReason: QuotaResetReason | null = null;

    if (isFuture) {
      projectedRemainingPct = projectedRemainingAt(
        (startMs + endMs) / 2,
        bounds,
        nowMs,
        liveRemainingPct,
        projection,
      );
    } else {
      // Advance monotonic bar cursor past bars ending at or before this slot.
      while (barCursor < bars.length && bars[barCursor]!.bucketEndMs <= startMs) {
        barCursor += 1;
      }
      let observedPct: number | null = null;
      for (let b = barCursor; b < bars.length; b += 1) {
        const bar = bars[b]!;
        if (bar.bucketStartMs >= endMs) break;
        if (bar.bucketEndMs <= startMs) continue;
        if (typeof bar.remainingPct === "number" && Number.isFinite(bar.remainingPct)) {
          observedPct = clampPct(bar.remainingPct);
        }
        if (bar.hasReset) {
          hasReset = true;
          if (bar.resetReasons.includes("credit_redeemed")) resetReason = "credit_redeemed";
          else if (resetReason !== "credit_redeemed" && bar.resetReasons.includes("rebound")) {
            resetReason = "rebound";
          } else if (resetReason === null) {
            resetReason = "scheduled";
          }
        }
      }
      if (rebounds.length > 0) {
        for (const event of rebounds) {
          if (event.detectedAtMs >= startMs && event.detectedAtMs < endMs) {
            hasReset = true;
            if (event.reason === "credit_redeemed") resetReason = "credit_redeemed";
            else if (resetReason !== "credit_redeemed") resetReason = event.reason;
          }
        }
      }
      const actual = isCurrent ? liveRemainingPct : observedPct;
      if (actual !== null) {
        remainingPct = actual;
        carriedPct = actual;
      } else if (carriedPct !== null) {
        remainingPct = carriedPct;
        estimated = true;
      }
    }

    const aheadOfPace =
      !isFuture &&
      remainingPct !== null &&
      paceRemaining - remainingPct > PACE_WARNING_DELTA_PCT;

    slots[i] = {
      index: i,
      startMs,
      endMs,
      x: isCurrent ? toX(nowMs) : toX((startMs + endMs) / 2),
      isFuture,
      remainingPct,
      projectedRemainingPct,
      estimated,
      paceRemainingPct: paceRemaining,
      aheadOfPace,
      hasReset,
      resetReason,
    };
  }
  return slots;
}

function buildCycleProjection(
  member: LimitPoolMember,
  bounds: CycleBounds,
  nowMs: number,
  nowX: number,
  nowY: number,
  toX: (ms: number) => number,
  toY: (remainingPct: number) => number,
): CycleProjection | null {
  const runsOutInMs = memberRunsOutInMs(member, nowMs);
  if (runsOutInMs !== null) {
    const atMs = Math.min(bounds.endMs, nowMs + runsOutInMs);
    const x1 = toX(atMs);
    const y1 = toY(0);
    return {
      kind: "runs_out",
      x0: nowX,
      y0: nowY,
      x1,
      y1,
      atMs,
      runsOutInMs,
      linePath: `M${coord(nowX, nowY)} L${coord(x1, y1)}`,
    };
  }
  const projectedRemainingPct = memberProjectedRemainingAtReset(member, nowMs);
  if (projectedRemainingPct !== null) {
    const x1 = toX(bounds.endMs);
    const y1 = toY(projectedRemainingPct);
    return {
      kind: "headroom",
      x0: nowX,
      y0: nowY,
      x1,
      y1,
      projectedRemainingPct,
      linePath: `M${coord(nowX, nowY)} L${coord(x1, y1)}`,
    };
  }
  return null;
}

/**
 * Computes single-cycle burndown/burn-up geometry spanning `[cycleStart, cycleEnd]`.
 * Returns null when the account does not have an active reset clock.
 */
export function cycleChartGeometry(args: {
  readonly bars: readonly QuotaBarPoint[];
  readonly resets: readonly QuotaResetEvent[];
  readonly member: LimitPoolMember;
  readonly nowMs: number;
  readonly width: number;
  readonly height: number;
  readonly displayMode: LimitDisplayMode;
}): CycleChartGeometry | null {
  const { bars, resets, member, nowMs, width, height, displayMode } = args;
  const bounds = memberCycleBounds(member.window, nowMs);
  if (!bounds) return null;

  const safeWidth = Number.isFinite(width) && width > 0 ? width : 0;
  const safeHeight = Number.isFinite(height) && height > 0 ? height : 136;
  const insetX = safeWidth > QUOTA_PLOT_INSET_X * 2 ? QUOTA_PLOT_INSET_X : 0;
  const drawableWidth = Math.max(0, safeWidth - insetX * 2);
  const drawableHeight = Math.max(1, safeHeight - QUOTA_PLOT_TOP - QUOTA_PLOT_BOTTOM);
  const baselineY = safeHeight - QUOTA_PLOT_BOTTOM;

  const toX = (ms: number) => {
    const frac = Math.max(0, Math.min(1, (ms - bounds.startMs) / bounds.durationMs));
    return insetX + frac * drawableWidth;
  };
  const toY = (remainingPct: number) => {
    const shown = displayMode === "used" ? 100 - remainingPct : remainingPct;
    return QUOTA_PLOT_TOP + (1 - shown / 100) * drawableHeight;
  };

  const liveRemainingPct = remainingPercent(member.window);
  const paceNowRemainingPct = Math.round(paceRemainingAt(nowMs, bounds));
  const nowX = toX(nowMs);
  const nowY = toY(liveRemainingPct);
  const paceNowY = toY(paceNowRemainingPct);
  const aheadOfPacePct = Math.round(paceNowRemainingPct - liveRemainingPct);

  const samples = collectCycleSamples(bars, bounds, nowMs, liveRemainingPct);
  const rebounds = findMidCycleRebounds(resets, bounds, nowMs);
  const gapThresholdMs =
    bounds.durationMs <= SHORT_CYCLE_MAX_MS ? SHORT_GAP_THRESHOLD_MS : LONG_GAP_THRESHOLD_MS;

  const { observedRuns, gapSegments, isolatedPoints, reboundMarkers } = splitObservedCurves(
    samples,
    rebounds,
    gapThresholdMs,
    toX,
    toY,
    baselineY,
  );

  const paceLinePath = `M${coord(toX(bounds.startMs), toY(100))} L${coord(toX(bounds.endMs), toY(0))}`;
  const projection = buildCycleProjection(member, bounds, nowMs, nowX, nowY, toX, toY);
  const slots = buildCycleSlots(bars, rebounds, bounds, nowMs, liveRemainingPct, projection, toX);

  return {
    bounds,
    nowMs,
    width: safeWidth,
    height: safeHeight,
    displayMode,
    nowX,
    nowY,
    paceNowY,
    liveRemainingPct,
    paceNowRemainingPct,
    aheadOfPacePct,
    paceLinePath,
    observedRuns,
    gapSegments,
    isolatedPoints,
    reboundMarkers,
    projection,
    slots,
  };
}

function projectionPrimitives(
  projection: CycleProjection,
  colors: CycleSvgColors,
): string[] {
  if (projection.kind === "runs_out") {
    const line = `<path d="${projection.linePath}" fill="none" stroke="${colors.warning}" stroke-width="1.75" stroke-dasharray="6 3" stroke-linecap="round"/>`;
    const r = 3.5;
    const xPath = `M${coord(projection.x1 - r, projection.y1 - r)} L${coord(projection.x1 + r, projection.y1 + r)} M${coord(projection.x1 + r, projection.y1 - r)} L${coord(projection.x1 - r, projection.y1 + r)}`;
    return [
      line,
      `<path d="${xPath}" fill="none" stroke="${colors.warning}" stroke-width="1.75" stroke-linecap="round"/>`,
    ];
  }
  const line = `<path d="${projection.linePath}" fill="none" stroke="${colors.series}" stroke-width="1.75" stroke-dasharray="6 3" stroke-opacity="0.55" stroke-linecap="round"/>`;
  return [
    line,
    `<circle cx="${compactCoord(projection.x1)}" cy="${compactCoord(projection.y1)}" r="3.25" fill="${colors.surface}" stroke="${colors.series}" stroke-opacity="0.6" stroke-width="1.75"/>`,
  ];
}

/**
 * Maps a Line-mode plot X coordinate onto the cycle slot whose time span covers that pixel,
 * using the same horizontal inset as `cycleChartGeometry`'s `toX` axis.
 */
export function cycleSlotIndexAt(x: number, geometry: CycleChartGeometry): number | null {
  const count = geometry.slots.length;
  if (count === 0 || geometry.width <= 0) return null;
  const insetX = geometry.width > QUOTA_PLOT_INSET_X * 2 ? QUOTA_PLOT_INSET_X : 0;
  const drawableWidth = Math.max(1, geometry.width - insetX * 2);
  const frac = Math.max(0, Math.min(1, (x - insetX) / drawableWidth));
  const timeMs = geometry.bounds.startMs + frac * geometry.bounds.durationMs;
  for (let i = 0; i < count; i += 1) {
    const slot = geometry.slots[i]!;
    if (timeMs < slot.endMs || i === count - 1) return i;
  }
  return count - 1;
}

/** Renders the single-cycle burndown/burn-up chart into a square-viewBox SVG. */
export function cycleChartSvg(geometry: CycleChartGeometry, colors: CycleSvgColors): string {
  const side = Math.max(1, chartCanvasSide({ width: geometry.width, height: geometry.height }));
  const parts: string[] = [];

  for (const run of geometry.observedRuns) {
    parts.push(`<path d="${run.areaPath}" fill="${colors.series}" fill-opacity="0.12"/>`);
  }
  for (const gap of geometry.gapSegments) {
    parts.push(
      `<path d="${gap.linePath}" fill="none" stroke="${colors.series}" stroke-width="1.75" stroke-dasharray="4 4" stroke-opacity="0.7" stroke-linecap="round"/>`,
    );
  }
  parts.push(
    `<path d="${geometry.paceLinePath}" fill="none" stroke="${colors.foreground}" stroke-width="1.25" stroke-dasharray="2 3" stroke-opacity="0.5" stroke-linecap="round"/>`,
  );
  parts.push(
    `<path d="M${coord(geometry.nowX, 0)} L${coord(geometry.nowX, geometry.height)}" fill="none" stroke="${colors.foreground}" stroke-width="1" stroke-opacity="0.32"/>`,
  );
  if (Math.abs(geometry.aheadOfPacePct) > PACE_WARNING_DELTA_PCT) {
    const ahead = geometry.aheadOfPacePct > 0;
    const deltaColor = ahead ? colors.warning : colors.series;
    const deltaOpacity = ahead ? "0.7" : "0.45";
    parts.push(
      `<path d="M${coord(geometry.nowX, geometry.nowY)} L${coord(geometry.nowX, geometry.paceNowY)}" fill="none" stroke="${deltaColor}" stroke-width="2" stroke-opacity="${deltaOpacity}"/>`,
    );
  }
  for (const run of geometry.observedRuns) {
    parts.push(
      `<path d="${run.linePath}" fill="none" stroke="${colors.series}" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>`,
    );
  }
  for (const pt of geometry.isolatedPoints) {
    parts.push(
      `<circle cx="${compactCoord(pt.x)}" cy="${compactCoord(pt.y)}" r="2.5" fill="${colors.series}"/>`,
    );
  }
  for (const marker of geometry.reboundMarkers) {
    const stroke =
      marker.reason === "credit_redeemed"
        ? (colors.credit ?? colors.series)
        : (colors.bonus ?? colors.series);
    parts.push(
      `<circle cx="${compactCoord(marker.x)}" cy="${compactCoord(marker.y)}" r="3" fill="${colors.surface}" stroke="${stroke}" stroke-width="1.75"/>`,
    );
  }
  if (geometry.projection) {
    parts.push(...projectionPrimitives(geometry.projection, colors));
  }
  parts.push(
    `<circle cx="${compactCoord(geometry.nowX)}" cy="${compactCoord(geometry.nowY)}" r="3.5" fill="${colors.series}" stroke="${colors.surface}" stroke-width="1.5"/>`,
  );

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${side} ${side}">${parts.join("")}</svg>`;
}

function formatShortEarlyDuration(ms: number): string {
  const hours = Math.round(ms / HOUR_MS);
  if (hours >= 24) {
    const days = Math.floor(hours / 24);
    const remHours = hours % 24;
    return remHours > 0 ? `${days}d ${remHours}h` : `${days}d`;
  }
  return hours >= 1 ? `${hours}h` : "<1h";
}

function summarizeCycleEnd(
  reset: QuotaResetEvent,
  resetIdx: number,
  bars: readonly QuotaBarPoint[],
  displayMode: LimitDisplayMode,
): string {
  const before = Math.round(clampPct(reset.beforeRemainingPct));
  if (before <= 1) {
    let zeroAtMs: number | null = null;
    for (let i = resetIdx - 1; i >= 0; i -= 1) {
      const bar = bars[i]!;
      if (bar.hasReset) break;
      const minPct = bar.minRemainingPct ?? bar.remainingPct;
      if (minPct !== null && minPct <= 1) zeroAtMs = bar.bucketStartMs;
      else if (minPct !== null) break;
    }
    if (zeroAtMs !== null && reset.detectedAtMs - zeroAtMs >= HOUR_MS) {
      return `hit 0 · ${formatShortEarlyDuration(reset.detectedAtMs - zeroAtMs)} early`;
    }
    return displayMode === "used" ? "hit 100%" : "hit 0%";
  }
  const pct = limitDisplayPercent(before, displayMode);
  return displayMode === "used" ? `${pct}% used` : `${pct}% unused`;
}

/** Computes human-readable cycle-end summaries keyed by reset bucket index for multi-cycle views. */
export function multiCycleResetSummaries(
  bars: readonly QuotaBarPoint[],
  resets: readonly QuotaResetEvent[],
  displayMode: LimitDisplayMode,
): ReadonlyMap<number, string> {
  const resetSummaries = new Map<number, string>();
  if (bars.length < 2) return resetSummaries;

  for (const reset of resets) {
    const idx = bars.findIndex(
      (bar) => reset.detectedAtMs >= bar.bucketStartMs && reset.detectedAtMs < bar.bucketEndMs,
    );
    if (idx >= 0 && !resetSummaries.has(idx)) {
      resetSummaries.set(idx, summarizeCycleEnd(reset, idx, bars, displayMode));
    }
  }
  return resetSummaries;
}
