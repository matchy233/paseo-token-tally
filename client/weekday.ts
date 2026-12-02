import { metricValue, type PeriodTotals, type UsageMetric } from "./aggregate.js";

export const WEEKDAY_ORDER = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"] as const;
export type WeekdayId = (typeof WEEKDAY_ORDER)[number];

const WEEKDAY_META: Readonly<Record<WeekdayId, { readonly label: string; readonly fullLabel: string }>> = {
  mon: { label: "Mon", fullLabel: "Monday" },
  tue: { label: "Tue", fullLabel: "Tuesday" },
  wed: { label: "Wed", fullLabel: "Wednesday" },
  thu: { label: "Thu", fullLabel: "Thursday" },
  fri: { label: "Fri", fullLabel: "Friday" },
  sat: { label: "Sat", fullLabel: "Saturday" },
  sun: { label: "Sun", fullLabel: "Sunday" },
};

const DAY_PERIOD_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;
const EMPTY_KEYS: ReadonlySet<string> = new Set();

export interface WeekdayRow {
  readonly id: WeekdayId;
  readonly label: string;
  readonly fullLabel: string;
  readonly value: number;
  readonly share: number;
  readonly ratio: number;
  readonly costUsd: number;
  readonly totalTokens: number;
  readonly periodKeys: readonly string[];
}

export interface WeekdaySummary {
  readonly total: number;
  readonly peak: number;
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
): WeekdaySummary {
  const buckets = collectWeekdayBuckets(periods, metric);
  const values = WEEKDAY_ORDER.map((id) => buckets[id].value);
  const total = values.reduce((sum, value) => sum + value, 0);
  const peak = Math.max(0, ...values);
  if (total <= 0) return { total: 0, peak: 0, rows: [] };
  const rows = WEEKDAY_ORDER.map((id): WeekdayRow => {
    const bucket = buckets[id];
    const meta = WEEKDAY_META[id];
    return {
      id,
      label: meta.label,
      fullLabel: meta.fullLabel,
      value: bucket.value,
      share: bucket.value / total,
      ratio: bucket.value / peak,
      costUsd: bucket.costUsd,
      totalTokens: bucket.totalTokens,
      periodKeys: bucket.periodKeys,
    };
  });
  return { total, peak, rows };
}

export function weekdayIdForKey(
  summary: WeekdaySummary,
  key: string | null,
): WeekdayId | null {
  if (key === null) return null;
  const direct = summary.rows.find((row) => row.id === key && row.value > 0);
  if (direct) return direct.id;
  const member = summary.rows.find((row) => row.periodKeys.includes(key));
  return member ? member.id : null;
}

export function weekdayItemKeys(
  summary: WeekdaySummary,
  activeId: string | null,
): ReadonlySet<string> {
  if (activeId === null) return EMPTY_KEYS;
  const row = summary.rows.find((entry) => entry.id === activeId);
  return row ? new Set(row.periodKeys) : new Set([activeId]);
}
