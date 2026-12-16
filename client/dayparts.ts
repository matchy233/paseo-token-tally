import { metricValue, type PeriodTotals, type UsageMetric } from "./aggregate.js";
import { positiveBounds, rowExtremum, type RowExtremum } from "./timeBuckets.js";
import { english, type MessageKey, type Translate } from "./translations.js";

export const DAYPART_ORDER = ["morning", "afternoon", "evening", "night"] as const;
export type DaypartId = (typeof DAYPART_ORDER)[number];

export interface DaypartBoundaries {
  readonly morning: number;
  readonly afternoon: number;
  readonly evening: number;
  readonly night: number;
}

export const DEFAULT_DAYPARTS: DaypartBoundaries = {
  morning: 6,
  afternoon: 12,
  evening: 18,
  night: 0,
};

const DAYPART_LABEL_KEYS: Readonly<Record<DaypartId, MessageKey>> = {
  morning: "dayparts.morning",
  afternoon: "dayparts.afternoon",
  evening: "dayparts.evening",
  night: "dayparts.night",
};

export const DAYPART_COLORS: Readonly<Record<DaypartId, string>> = {
  morning: "#e8b22e",
  afternoon: "#3b9ae1",
  evening: "#e06c4d",
  night: "#534fb5",
};

export interface DaypartRange {
  readonly id: DaypartId;
  readonly label: string;
  readonly color: string;
  readonly startHour: number;
  readonly endHour: number;
  readonly durationHours: number;
  readonly rangeLabel: string;
  readonly shortRange: string;
}

export interface DaypartTotals {
  readonly id: DaypartId;
  readonly label: string;
  readonly shortRange: string;
  readonly color: string;
  readonly value: number;
  readonly costUsd: number;
  readonly totalTokens: number;
  readonly periodKeys: readonly string[];
}

export interface DaypartRow extends DaypartTotals {
  readonly share: number;
  readonly ratio: number;
  readonly extremum: RowExtremum;
}

export interface DaypartSummary {
  readonly total: number;
  readonly peak: number;
  readonly lowest: number;
  readonly rows: readonly DaypartRow[];
}

function mod24(hour: number): number {
  return ((hour % 24) + 24) % 24;
}

function isWholeHour(value: number): boolean {
  return Number.isInteger(value) && value >= 0 && value <= 23;
}

export function formatHour(hour: number): string {
  return `${String(mod24(hour)).padStart(2, "0")}:00`;
}

function formatShortHour(hour: number): string {
  return String(mod24(hour)).padStart(2, "0");
}

function spanHours(start: number, end: number): number {
  return mod24(end - start);
}

/** True when all four start hours are valid 0..23 integers partitioning the 24h clock with no gaps or overlaps. */
export function isValidDaypartBoundaries(boundaries: DaypartBoundaries): boolean {
  const hours = DAYPART_ORDER.map((id) => boundaries[id]);
  if (!hours.every(isWholeHour)) return false;
  let total = 0;
  for (let index = 0; index < hours.length; index += 1) {
    const start = hours[index] ?? 0;
    const end = hours[(index + 1) % hours.length] ?? 0;
    const duration = spanHours(start, end);
    if (duration <= 0) return false;
    total += duration;
  }
  return total === 24;
}

export function sameDaypartBoundaries(
  left: DaypartBoundaries,
  right: DaypartBoundaries,
): boolean {
  return DAYPART_ORDER.every((id) => left[id] === right[id]);
}

export function daypartRanges(
  boundaries: DaypartBoundaries,
  t: Translate = english,
): readonly DaypartRange[] {
  const safe = isValidDaypartBoundaries(boundaries) ? boundaries : DEFAULT_DAYPARTS;
  return DAYPART_ORDER.map((id, index): DaypartRange => {
    const startHour = safe[id];
    const nextId = DAYPART_ORDER[(index + 1) % DAYPART_ORDER.length] ?? "morning";
    const endHour = safe[nextId];
    return {
      id,
      label: t(DAYPART_LABEL_KEYS[id]),
      color: DAYPART_COLORS[id],
      startHour,
      endHour,
      durationHours: spanHours(startHour, endHour),
      rangeLabel: `${formatHour(startHour)}\u2013${formatHour(endHour)}`,
      shortRange: `${formatShortHour(startHour)}\u2013${formatShortHour(endHour)}`,
    };
  });
}

function neighborBounds(
  boundaries: DaypartBoundaries,
  id: DaypartId,
): { readonly prev: number; readonly next: number } {
  const index = DAYPART_ORDER.indexOf(id);
  const prevId = DAYPART_ORDER[(index + DAYPART_ORDER.length - 1) % DAYPART_ORDER.length] ?? "night";
  const nextId = DAYPART_ORDER[(index + 1) % DAYPART_ORDER.length] ?? "afternoon";
  return { prev: boundaries[prevId], next: boundaries[nextId] };
}

export function canStepDaypartBoundary(
  boundaries: DaypartBoundaries,
  id: DaypartId,
  delta: -1 | 1,
): boolean {
  if (!isValidDaypartBoundaries(boundaries)) return false;
  const { prev, next } = neighborBounds(boundaries, id);
  const candidate = mod24(boundaries[id] + delta);
  if (candidate === prev || candidate === next) return false;
  return spanHours(prev, candidate) + spanHours(candidate, next) === spanHours(prev, next);
}

export function stepDaypartBoundary(
  boundaries: DaypartBoundaries,
  id: DaypartId,
  delta: -1 | 1,
): DaypartBoundaries {
  if (!canStepDaypartBoundary(boundaries, id, delta)) return boundaries;
  return { ...boundaries, [id]: mod24(boundaries[id] + delta) };
}

const HOUR_PERIOD_PATTERN = /T(\d{2})$/;

export function periodHour(period: string): number | null {
  const match = HOUR_PERIOD_PATTERN.exec(period);
  if (!match) return null;
  const hour = Number(match[1]);
  return isWholeHour(hour) ? hour : null;
}

export function daypartForHour(hour: number, boundaries: DaypartBoundaries): DaypartId {
  const normalized = mod24(hour);
  for (const range of daypartRanges(boundaries)) {
    if (spanHours(range.startHour, normalized) < range.durationHours) return range.id;
  }
  return "night";
}

interface MutableBucket {
  costUsd: number;
  totalTokens: number;
  value: number;
  readonly periodKeys: string[];
}

function emptyDaypartBuckets(): Record<DaypartId, MutableBucket> {
  return {
    morning: { costUsd: 0, totalTokens: 0, value: 0, periodKeys: [] },
    afternoon: { costUsd: 0, totalTokens: 0, value: 0, periodKeys: [] },
    evening: { costUsd: 0, totalTokens: 0, value: 0, periodKeys: [] },
    night: { costUsd: 0, totalTokens: 0, value: 0, periodKeys: [] },
  };
}

export function aggregateDayparts(
  periods: readonly PeriodTotals[],
  boundaries: DaypartBoundaries,
  metric: UsageMetric,
  t: Translate = english,
): readonly DaypartTotals[] {
  const ranges = daypartRanges(boundaries, t);
  const buckets = emptyDaypartBuckets();
  for (const period of periods) {
    const hour = periodHour(period.period);
    const value = metricValue(period, metric);
    if (hour === null || value <= 0) continue;
    const bucket = buckets[daypartForHour(hour, boundaries)];
    bucket.costUsd += period.costUsd;
    bucket.totalTokens += period.totalTokens;
    bucket.value += value;
    bucket.periodKeys.push(period.period);
  }
  return ranges.map((range): DaypartTotals => {
    const bucket = buckets[range.id];
    return {
      id: range.id,
      label: range.label,
      shortRange: range.shortRange,
      color: range.color,
      value: bucket.value,
      costUsd: bucket.costUsd,
      totalTokens: bucket.totalTokens,
      periodKeys: bucket.periodKeys,
    };
  });
}

export function summarizeDayparts(
  periods: readonly PeriodTotals[],
  boundaries: DaypartBoundaries,
  metric: UsageMetric,
  t: Translate = english,
): DaypartSummary {
  const entries = aggregateDayparts(periods, boundaries, metric, t);
  const values = entries.map((entry) => entry.value);
  const total = values.reduce((sum, value) => sum + value, 0);
  const bounds = positiveBounds(values);
  if (total <= 0) return { total: 0, peak: 0, lowest: 0, rows: [] };
  const rows = entries.map((entry): DaypartRow => ({
    ...entry,
    share: entry.value / total,
    ratio: entry.value / bounds.peak,
    extremum: rowExtremum(entry.value, bounds),
  }));
  return { total, peak: bounds.peak, lowest: bounds.lowest, rows };
}
