import type { PeriodTotals, UsageMetric } from "./aggregate.js";
import {
  type BucketRank,
  type BucketSummary,
  rankBuckets,
  sumBuckets,
  type TimeBucket,
} from "./timeBuckets.js";

export const WEEKDAY_ORDER = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"] as const;
export type WeekdayId = (typeof WEEKDAY_ORDER)[number];

const WEEKDAY_NAMES: Readonly<Record<WeekdayId, string>> = {
  mon: "Monday",
  tue: "Tuesday",
  wed: "Wednesday",
  thu: "Thursday",
  fri: "Friday",
  sat: "Saturday",
  sun: "Sunday",
};

export interface WeekdayRow extends TimeBucket<WeekdayId>, BucketRank {
  readonly label: string;
  readonly fullLabel: string;
}

export type WeekdaySummary = BucketSummary<WeekdayRow>;

/** The weekday of a calendar day `YYYY-MM-DD`, in no time zone; null for anything else. */
export function periodWeekday(period: string): WeekdayId | null {
  const noon = new Date(`${period}T12:00Z`);
  // A day its month does not have is either no date or one of the next month.
  if (Number.isNaN(noon.getTime()) || !noon.toISOString().startsWith(`${period}T`)) return null;
  return WEEKDAY_ORDER[(noon.getUTCDay() + 6) % 7] ?? null;
}

export function aggregateWeekdays(
  periods: readonly PeriodTotals[],
  metric: UsageMetric,
): WeekdaySummary {
  return rankBuckets(
    sumBuckets(WEEKDAY_ORDER, periods, metric, periodWeekday).map((bucket) => {
      const fullLabel = WEEKDAY_NAMES[bucket.id];
      return { ...bucket, label: fullLabel.slice(0, 3), fullLabel };
    }),
  );
}
