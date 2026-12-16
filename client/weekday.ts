import { metricValue, type PeriodTotals, type UsageMetric } from "./aggregate.js";
import { positiveBounds, rowExtremum, type RowExtremum } from "./timeBuckets.js";
import { english, type MessageKey, type Translate } from "./translations.js";

export const WEEKDAY_ORDER = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"] as const;
export type WeekdayId = (typeof WEEKDAY_ORDER)[number];

const WEEKDAY_LABEL_KEYS: Readonly<Record<WeekdayId, { readonly short: MessageKey; readonly full: MessageKey }>> = {
  mon: { short: "weekday.mon.short", full: "weekday.mon.full" },
  tue: { short: "weekday.tue.short", full: "weekday.tue.full" },
  wed: { short: "weekday.wed.short", full: "weekday.wed.full" },
  thu: { short: "weekday.thu.short", full: "weekday.thu.full" },
  fri: { short: "weekday.fri.short", full: "weekday.fri.full" },
  sat: { short: "weekday.sat.short", full: "weekday.sat.full" },
  sun: { short: "weekday.sun.short", full: "weekday.sun.full" },
};

const DAY_PERIOD_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;

export interface WeekdayRow {
  readonly id: WeekdayId;
  readonly label: string;
  readonly fullLabel: string;
  readonly value: number;
  readonly share: number;
  readonly ratio: number;
  readonly extremum: RowExtremum;
  readonly costUsd: number;
  readonly totalTokens: number;
  readonly periodKeys: readonly string[];
}

export interface WeekdaySummary {
  readonly total: number;
  readonly peak: number;
  readonly lowest: number;
  readonly rows: readonly WeekdayRow[];
}

/** Parses a local calendar day key `YYYY-MM-DD` to its Monday-first weekday ID without timezone drift. */
export function periodWeekday(period: string): WeekdayId | null {
  const match = DAY_PERIOD_PATTERN.exec(period);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(Date.UTC(year, month - 1, day, 12));
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  ) {
    return null;
  }
  return WEEKDAY_ORDER[(date.getUTCDay() + 6) % 7] ?? null;
}

interface MutableWeekdayBucket {
  costUsd: number;
  totalTokens: number;
  value: number;
  readonly periodKeys: string[];
}

function emptyWeekdayBuckets(): Record<WeekdayId, MutableWeekdayBucket> {
  return {
    mon: { costUsd: 0, totalTokens: 0, value: 0, periodKeys: [] },
    tue: { costUsd: 0, totalTokens: 0, value: 0, periodKeys: [] },
    wed: { costUsd: 0, totalTokens: 0, value: 0, periodKeys: [] },
    thu: { costUsd: 0, totalTokens: 0, value: 0, periodKeys: [] },
    fri: { costUsd: 0, totalTokens: 0, value: 0, periodKeys: [] },
    sat: { costUsd: 0, totalTokens: 0, value: 0, periodKeys: [] },
    sun: { costUsd: 0, totalTokens: 0, value: 0, periodKeys: [] },
  };
}

function collectWeekdayBuckets(
  periods: readonly PeriodTotals[],
  metric: UsageMetric,
): Record<WeekdayId, MutableWeekdayBucket> {
  const buckets = emptyWeekdayBuckets();
  for (const period of periods) {
    const weekday = periodWeekday(period.period);
    const value = metricValue(period, metric);
    if (weekday === null || value <= 0) continue;
    const bucket = buckets[weekday];
    bucket.costUsd += period.costUsd;
    bucket.totalTokens += period.totalTokens;
    bucket.value += value;
    bucket.periodKeys.push(period.period);
  }
  return buckets;
}

export function aggregateWeekdays(
  periods: readonly PeriodTotals[],
  metric: UsageMetric,
  t: Translate = english,
): WeekdaySummary {
  const buckets = collectWeekdayBuckets(periods, metric);
  const values = WEEKDAY_ORDER.map((id) => buckets[id].value);
  const total = values.reduce((sum, value) => sum + value, 0);
  const bounds = positiveBounds(values);
  if (total <= 0) return { total: 0, peak: 0, lowest: 0, rows: [] };
  const rows = WEEKDAY_ORDER.map((id): WeekdayRow => {
    const bucket = buckets[id];
    const keys = WEEKDAY_LABEL_KEYS[id];
    return {
      id,
      label: t(keys.short),
      fullLabel: t(keys.full),
      value: bucket.value,
      share: bucket.value / total,
      ratio: bucket.value / bounds.peak,
      extremum: rowExtremum(bucket.value, bounds),
      costUsd: bucket.costUsd,
      totalTokens: bucket.totalTokens,
      periodKeys: bucket.periodKeys,
    };
  });
  return { total, peak: bounds.peak, lowest: bounds.lowest, rows };
}
