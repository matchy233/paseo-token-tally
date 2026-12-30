import type { PeriodTotals, UsageMetric } from "./aggregate.js";
import { DAYPART_COLORS } from "./palette.js";
import {
  type BucketRank,
  type BucketSummary,
  rankBuckets,
  sumBuckets,
  type TimeBucket,
} from "./timeBuckets.js";

export const DAYPART_ORDER = ["morning", "afternoon", "evening", "night"] as const;
export type DaypartId = (typeof DAYPART_ORDER)[number];

/** The hour each part of the day starts at. */
export type DaypartBoundaries = Readonly<Record<DaypartId, number>>;

export const DEFAULT_DAYPARTS: DaypartBoundaries = {
  morning: 6,
  afternoon: 12,
  evening: 18,
  night: 0,
};

export const DAYPART_LABELS: Readonly<Record<DaypartId, string>> = {
  morning: "Morning",
  afternoon: "Afternoon",
  evening: "Evening",
  night: "Night",
};

export { DAYPART_COLORS };

interface DaypartLook {
  readonly label: string;
  readonly color: string;
  readonly shortRange: string;
}

export interface DaypartRange extends DaypartLook {
  readonly id: DaypartId;
  readonly startHour: number;
  readonly endHour: number;
  readonly durationHours: number;
  readonly rangeLabel: string;
}

export interface DaypartTotals extends TimeBucket<DaypartId>, DaypartLook {}
export interface DaypartRow extends DaypartTotals, BucketRank {}
export type DaypartSummary = BucketSummary<DaypartRow>;

const mod24 = (hour: number) => ((hour % 24) + 24) % 24;
const isWholeHour = (hour: number) => Number.isInteger(hour) && hour >= 0 && hour <= 23;
const shortHour = (hour: number) => String(mod24(hour)).padStart(2, "0");

export function formatHour(hour: number): string {
  return `${shortHour(hour)}:00`;
}

/** The start hour of the part that comes after `id`. */
function endOf(boundaries: DaypartBoundaries, id: DaypartId): number {
  return boundaries[DAYPART_ORDER[(DAYPART_ORDER.indexOf(id) + 1) % DAYPART_ORDER.length]!];
}

/** True when the four start hours are whole and divide the day without gaps or overlaps. */
export function isValidDaypartBoundaries(boundaries: DaypartBoundaries): boolean {
  const hours = DAYPART_ORDER.map((id) => mod24(endOf(boundaries, id) - boundaries[id]));
  return (
    DAYPART_ORDER.every((id) => isWholeHour(boundaries[id])) &&
    hours.every((duration) => duration > 0) &&
    hours.reduce((sum, duration) => sum + duration) === 24
  );
}

export function sameDaypartBoundaries(left: DaypartBoundaries, right: DaypartBoundaries): boolean {
  return DAYPART_ORDER.every((id) => left[id] === right[id]);
}

export function daypartRanges(boundaries: DaypartBoundaries): readonly DaypartRange[] {
  const safe = isValidDaypartBoundaries(boundaries) ? boundaries : DEFAULT_DAYPARTS;
  return DAYPART_ORDER.map((id) => {
    const startHour = safe[id];
    const endHour = endOf(safe, id);
    return {
      id,
      label: DAYPART_LABELS[id],
      color: DAYPART_COLORS[id],
      startHour,
      endHour,
      durationHours: mod24(endHour - startHour),
      rangeLabel: `${formatHour(startHour)}–${formatHour(endHour)}`,
      shortRange: `${shortHour(startHour)}–${shortHour(endHour)}`,
    };
  });
}

const stepped = (boundaries: DaypartBoundaries, id: DaypartId, delta: -1 | 1) => ({
  ...boundaries,
  [id]: mod24(boundaries[id] + delta),
});

export function canStepDaypartBoundary(
  boundaries: DaypartBoundaries,
  id: DaypartId,
  delta: -1 | 1,
): boolean {
  return [boundaries, stepped(boundaries, id, delta)].every(isValidDaypartBoundaries);
}

export function stepDaypartBoundary(
  boundaries: DaypartBoundaries,
  id: DaypartId,
  delta: -1 | 1,
): DaypartBoundaries {
  return canStepDaypartBoundary(boundaries, id, delta)
    ? stepped(boundaries, id, delta)
    : boundaries;
}

export function periodHour(period: string): number | null {
  const hour = Number(/T(\d{2})$/.exec(period)?.[1]);
  return isWholeHour(hour) ? hour : null;
}

export function daypartForHour(hour: number, boundaries: DaypartBoundaries): DaypartId {
  const range = daypartRanges(boundaries).find(
    ({ startHour, durationHours }) => mod24(hour - startHour) < durationHours,
  );
  return range?.id ?? "night";
}

export function aggregateDayparts(
  periods: readonly PeriodTotals[],
  boundaries: DaypartBoundaries,
  metric: UsageMetric,
): readonly DaypartTotals[] {
  const ranges = daypartRanges(boundaries);
  const idOf = (period: string) => {
    const hour = periodHour(period);
    return hour === null ? null : daypartForHour(hour, boundaries);
  };
  return sumBuckets(DAYPART_ORDER, periods, metric, idOf).map((bucket, index) => {
    const { label, color, shortRange } = ranges[index]!;
    return { ...bucket, label, color, shortRange };
  });
}

export function summarizeDayparts(
  periods: readonly PeriodTotals[],
  boundaries: DaypartBoundaries,
  metric: UsageMetric,
): DaypartSummary {
  return rankBuckets(aggregateDayparts(periods, boundaries, metric));
}
