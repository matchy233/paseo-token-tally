// Geometry and SVG of the current quota cycle: what was left over time against an even pace, and
// where the average rate of use leads. Also the notes that say how past cycles ended.
import type {
  QuotaBarPoint,
  QuotaResetEvent,
  QuotaResetReason,
} from "../shared/contracts/quota.js";
import {
  chartCanvasSide,
  linePathOf,
  type Point,
  ROUND_ENDS,
  type Size,
  svgArea,
  svgCanvas,
  svgDot,
  svgLine,
} from "./chart.js";
import {
  type CycleBounds,
  type LimitDisplayMode,
  limitDisplayPercent,
  type LimitPoolMember,
  memberCycleBounds,
  memberProjectedRemainingAtReset,
  memberRunsOutInMs,
  remainingPercent,
} from "./limits.js";
import { areaPathOf, finitePct, namedReasons, plotFrame, strongestReason } from "./quotaPlot.js";

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;
const SHORT_CYCLE_MAX_MS = 12 * HOUR_MS;
export const PACE_WARNING_DELTA_PCT = 5;

interface Sample {
  readonly timeMs: number;
  readonly remainingPct: number;
}

export interface CycleProjection {
  readonly kind: "runs_out" | "headroom";
  readonly end: Point;
  /** When the allowance runs out, else when it resets. */
  readonly atMs: number;
  readonly projectedRemainingPct: number;
}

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
  readonly resetReason: QuotaResetReason | null;
}

export interface CycleChartGeometry extends Size, ReturnType<typeof observedCurves> {
  readonly bounds: CycleBounds;
  readonly insetX: number;
  readonly drawableWidth: number;
  readonly nowX: number;
  readonly nowY: number;
  readonly paceNowY: number;
  readonly paceNowRemainingPct: number;
  /** Positive means ahead of pace (burning faster than even pace); negative means headroom. */
  readonly aheadOfPacePct: number;
  readonly paceLinePath: string;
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

const clampPct = (value: number) => finitePct(value) ?? 0;
const clampShare = (value: number) => Math.max(0, Math.min(1, value));

const paceRemainingAt = (timeMs: number, { endMs, durationMs }: CycleBounds) =>
  clampPct(((endMs - timeMs) / durationMs) * 100);

function slotDuration(durationMs: number): number {
  if (durationMs <= 6 * HOUR_MS) return 10 * MINUTE_MS;
  if (durationMs <= SHORT_CYCLE_MAX_MS) return 20 * MINUTE_MS;
  if (durationMs <= 2 * DAY_MS) return HOUR_MS;
  return durationMs <= 10 * DAY_MS ? 4 * HOUR_MS : 12 * HOUR_MS;
}

function cycleSamples(
  bars: readonly QuotaBarPoint[],
  bounds: CycleBounds,
  nowMs: number,
  live: number,
): readonly Sample[] {
  const samples: Sample[] = [];
  const add = (timeMs: number, remainingPct: number) => {
    const last = samples.at(-1);
    if (last && timeMs - last.timeMs < 1000) samples.pop();
    samples.push({ timeMs, remainingPct });
  };
  for (const { bucketStartMs, bucketEndMs, remainingPct } of bars) {
    const pct = finitePct(remainingPct);
    if (pct === null || bucketEndMs <= bounds.startMs || bucketStartMs > nowMs) continue;
    // A bucket stores its last snapshot, so its value belongs to its end.
    add(Math.max(bounds.startMs, Math.min(bucketEndMs, nowMs)), pct);
  }
  add(nowMs, live);
  return samples;
}

/** The observed line, cut where nothing was recorded for a while, with a step up at each rebound. */
function observedCurves(
  samples: readonly Sample[],
  rebounds: readonly QuotaResetEvent[],
  gapMs: number,
  toPoint: (sample: Sample) => Point,
  baselineY: number,
) {
  const observedRuns: { readonly linePath: string; readonly areaPath: string }[] = [];
  const gapSegments: string[] = [];
  const isolatedPoints: Point[] = [];
  const reboundMarkers: (Point & { readonly reason: QuotaResetReason })[] = [];
  let run: Sample[] = [];
  const endRun = () => {
    const points = run.map(toPoint);
    if (points.length === 1) isolatedPoints.push(points[0]!);
    else
      observedRuns.push({ linePath: linePathOf(points), areaPath: areaPathOf(points, baselineY) });
    run = [];
  };
  for (const sample of samples) {
    let before = run.at(-1);
    const from = before?.timeMs ?? Infinity;
    const rebound = rebounds.find(
      ({ detectedAtMs }) => detectedAtMs > from && detectedAtMs <= sample.timeMs,
    );
    if (before && rebound) {
      const timeMs = rebound.detectedAtMs;
      run.push({ ...before, timeMs });
      before = { ...sample, timeMs };
      run.push(before);
      reboundMarkers.push({ ...toPoint(before), reason: rebound.reason });
    }
    if (before && sample.timeMs - before.timeMs > gapMs) {
      endRun();
      gapSegments.push(linePathOf([toPoint(before), toPoint(sample)]));
    }
    run.push(sample);
  }
  endRun();
  return { observedRuns, gapSegments, isolatedPoints, reboundMarkers };
}

function projectionOf(
  member: LimitPoolMember,
  bounds: CycleBounds,
  nowMs: number,
  toPoint: (sample: Sample) => Point,
): CycleProjection | null {
  const runsOutInMs = memberRunsOutInMs(member, nowMs);
  const remainingPct = runsOutInMs === null ? memberProjectedRemainingAtReset(member, nowMs) : 0;
  if (remainingPct === null) return null;
  const atMs = Math.min(bounds.endMs, nowMs + (runsOutInMs ?? Infinity));
  return {
    kind: runsOutInMs === null ? "headroom" : "runs_out",
    end: toPoint({ timeMs: atMs, remainingPct }),
    atMs,
    projectedRemainingPct: remainingPct,
  };
}

function projectedRemainingAt(
  timeMs: number,
  nowMs: number,
  live: number,
  { kind, atMs, projectedRemainingPct }: CycleProjection,
): number {
  const share = clampShare((timeMs - nowMs) / Math.max(1, atMs - nowMs));
  return clampPct(
    kind === "runs_out" ? live * (1 - share) : live + (projectedRemainingPct - live) * share,
  );
}

function cycleSlots(
  bars: readonly QuotaBarPoint[],
  rebounds: readonly QuotaResetEvent[],
  bounds: CycleBounds,
  nowMs: number,
  live: number,
  projection: CycleProjection | null,
  toX: (ms: number) => number,
): CycleBarSlot[] {
  const stepMs = slotDuration(bounds.durationMs);
  const count = Math.max(1, Math.ceil(bounds.durationMs / stepMs));
  let carried: number | null = null;
  return Array.from({ length: count }, (_, index): CycleBarSlot => {
    const startMs = bounds.startMs + index * stepMs;
    const endMs = Math.min(bounds.endMs, startMs + stepMs);
    const middleMs = (startMs + endMs) / 2;
    const paceRemainingPct = paceRemainingAt(endMs, bounds);
    if (startMs > nowMs) {
      return {
        index,
        startMs,
        endMs,
        x: toX(middleMs),
        isFuture: true,
        remainingPct: null,
        projectedRemainingPct:
          projection && projectedRemainingAt(middleMs, nowMs, live, projection),
        estimated: false,
        paceRemainingPct,
        aheadOfPace: false,
        resetReason: null,
      };
    }
    const isCurrent = nowMs < endMs || index === count - 1;
    const within = bars.filter((bar) => bar.bucketStartMs < endMs && bar.bucketEndMs > startMs);
    const observed = within.reduce<number | null>(
      (last, bar) => finitePct(bar.remainingPct) ?? last,
      null,
    );
    const actual = isCurrent ? live : observed;
    const remainingPct = actual ?? carried;
    carried = remainingPct;
    const reasons = new Set<QuotaResetReason>(within.flatMap(namedReasons));
    for (const { detectedAtMs, reason } of rebounds) {
      if (detectedAtMs >= startMs && detectedAtMs < endMs) reasons.add(reason);
    }
    return {
      index,
      startMs,
      endMs,
      x: toX(isCurrent ? nowMs : middleMs),
      isFuture: false,
      remainingPct,
      projectedRemainingPct: null,
      estimated: actual === null && remainingPct !== null,
      paceRemainingPct,
      aheadOfPace:
        remainingPct !== null && paceRemainingPct - remainingPct > PACE_WARNING_DELTA_PCT,
      resetReason: strongestReason(reasons) ?? null,
    };
  });
}

/** Null when the account has no active reset clock. */
export function cycleChartGeometry({
  bars,
  resets,
  member,
  nowMs,
  width,
  height,
  displayMode,
}: {
  readonly bars: readonly QuotaBarPoint[];
  readonly resets: readonly QuotaResetEvent[];
  readonly member: LimitPoolMember;
  readonly nowMs: number;
  readonly width: number;
  readonly height: number;
  readonly displayMode: LimitDisplayMode;
}): CycleChartGeometry | null {
  const bounds = memberCycleBounds(member.window, nowMs);
  if (!bounds) return null;
  const { toY, baselineY, ...frame } = plotFrame(width, height, 136, displayMode);
  const toX = (ms: number) =>
    frame.insetX + clampShare((ms - bounds.startMs) / bounds.durationMs) * frame.drawableWidth;
  const toPoint = ({ timeMs, remainingPct }: Sample): Point => ({
    x: toX(timeMs),
    y: toY(remainingPct),
  });
  const live = remainingPercent(member.window);
  const pace = Math.round(paceRemainingAt(nowMs, bounds));
  const rebounds = resets.filter(
    ({ detectedAtMs, reason }) =>
      reason !== "scheduled" && detectedAtMs > bounds.startMs + MINUTE_MS && detectedAtMs <= nowMs,
  );
  const projection = projectionOf(member, bounds, nowMs, toPoint);
  return {
    ...frame,
    ...observedCurves(
      cycleSamples(bars, bounds, nowMs, live),
      rebounds,
      bounds.durationMs <= SHORT_CYCLE_MAX_MS ? 35 * MINUTE_MS : 6.5 * HOUR_MS,
      toPoint,
      baselineY,
    ),
    bounds,
    nowX: toX(nowMs),
    nowY: toY(live),
    paceNowY: toY(pace),
    paceNowRemainingPct: pace,
    aheadOfPacePct: Math.round(pace - live),
    paceLinePath: linePathOf([
      { x: toX(bounds.startMs), y: toY(100) },
      { x: toX(bounds.endMs), y: toY(0) },
    ]),
    projection,
    slots: cycleSlots(bars, rebounds, bounds, nowMs, live, projection, toX),
  };
}

/** The slot whose time span covers a plot X coordinate. */
export function cycleSlotIndexAt(
  x: number,
  { bounds, insetX, drawableWidth, slots }: CycleChartGeometry,
): number | null {
  if (slots.length === 0 || drawableWidth <= 0) return null;
  const timeMs = bounds.startMs + clampShare((x - insetX) / drawableWidth) * bounds.durationMs;
  const index = slots.findIndex(({ endMs }) => timeMs < endMs);
  return index < 0 ? slots.length - 1 : index;
}

const ROUND = ' stroke-linecap="round"';

function projectionShapes(from: Point, { kind, end }: CycleProjection, colors: CycleSvgColors) {
  const path = linePathOf([from, end]);
  if (kind === "headroom") {
    return [
      svgLine(path, colors.series, 1.75, ` stroke-dasharray="6 3" stroke-opacity="0.55"${ROUND}`),
      svgDot(
        end,
        3.25,
        colors.surface,
        ` stroke="${colors.series}" stroke-opacity="0.6" stroke-width="1.75"`,
      ),
    ];
  }
  const corner = (x: number, y: number) => ({ x: end.x + x * 3.5, y: end.y + y * 3.5 });
  const cross = [
    linePathOf([corner(-1, -1), corner(1, 1)]),
    linePathOf([corner(1, -1), corner(-1, 1)]),
  ].join(" ");
  return [
    svgLine(path, colors.warning, 1.75, ` stroke-dasharray="6 3"${ROUND}`),
    svgLine(cross, colors.warning, 1.75, ROUND),
  ];
}

export function cycleChartSvg(geometry: CycleChartGeometry, colors: CycleSvgColors): string {
  const { nowX, nowY, observedRuns, projection, aheadOfPacePct } = geometry;
  const { series, foreground, surface } = colors;
  const atNow = (y0: number, y1: number) =>
    linePathOf([
      { x: nowX, y: y0 },
      { x: nowX, y: y1 },
    ]);
  const paceDelta =
    aheadOfPacePct > 0
      ? svgLine(atNow(nowY, geometry.paceNowY), colors.warning, 2, ' stroke-opacity="0.7"')
      : svgLine(atNow(nowY, geometry.paceNowY), series, 2, ' stroke-opacity="0.45"');
  return svgCanvas(
    chartCanvasSide(geometry),
    [
      ...observedRuns.map(({ areaPath }) => svgArea(areaPath, series, 0.12)),
      ...geometry.gapSegments.map((path) =>
        svgLine(path, series, 1.75, ` stroke-dasharray="4 4" stroke-opacity="0.7"${ROUND}`),
      ),
      svgLine(
        geometry.paceLinePath,
        foreground,
        1.25,
        ` stroke-dasharray="2 3" stroke-opacity="0.5"${ROUND}`,
      ),
      svgLine(atNow(0, geometry.height), foreground, 1, ' stroke-opacity="0.32"'),
      Math.abs(aheadOfPacePct) > PACE_WARNING_DELTA_PCT ? paceDelta : "",
      ...observedRuns.map(({ linePath }) => svgLine(linePath, series, 2, ROUND_ENDS)),
      ...geometry.isolatedPoints.map((point) => svgDot(point, 2.5, series)),
      ...geometry.reboundMarkers.map((marker) => {
        const color = marker.reason === "credit_redeemed" ? colors.credit : colors.bonus;
        return svgDot(marker, 3, surface, ` stroke="${color ?? series}" stroke-width="1.75"`);
      }),
      ...(projection ? projectionShapes({ x: nowX, y: nowY }, projection, colors) : []),
      svgDot({ x: nowX, y: nowY }, 3.5, series, ` stroke="${surface}" stroke-width="1.5"`),
    ].join(""),
  );
}

function cycleEndNote(
  reset: QuotaResetEvent,
  index: number,
  bars: readonly QuotaBarPoint[],
  displayMode: LimitDisplayMode,
): string {
  const used = displayMode === "used";
  const before = Math.round(clampPct(reset.beforeRemainingPct));
  if (before > 1) return `${limitDisplayPercent(before, displayMode)}% ${used ? "used" : "unused"}`;
  let emptySinceMs = reset.detectedAtMs;
  for (let at = index - 1; at >= 0 && !bars[at]!.hasReset; at -= 1) {
    const { minRemainingPct, remainingPct, bucketStartMs } = bars[at]!;
    const least = minRemainingPct ?? remainingPct;
    if (least === null) continue;
    if (least > 1) break;
    emptySinceMs = bucketStartMs;
  }
  const earlyMs = reset.detectedAtMs - emptySinceMs;
  if (earlyMs < HOUR_MS) return used ? "hit 100%" : "hit 0%";
  const hours = Math.round(earlyMs / HOUR_MS);
  const parts = [hours >= 24 && `${Math.floor(hours / 24)}d`, hours % 24 > 0 && `${hours % 24}h`];
  return `hit 0 · ${parts.filter(Boolean).join(" ")} early`;
}

/** How the cycle before each reset ended, by the reset's bucket. */
export function multiCycleResetSummaries(
  bars: readonly QuotaBarPoint[],
  resets: readonly QuotaResetEvent[],
  displayMode: LimitDisplayMode,
): ReadonlyMap<number, string> {
  const notes = new Map<number, string>();
  if (bars.length < 2) return notes;
  for (const reset of resets) {
    const { detectedAtMs } = reset;
    const index = bars.findIndex(
      ({ bucketStartMs, bucketEndMs }) =>
        detectedAtMs >= bucketStartMs && detectedAtMs < bucketEndMs,
    );
    if (index >= 0 && !notes.has(index)) {
      notes.set(index, cycleEndNote(reset, index, bars, displayMode));
    }
  }
  return notes;
}
