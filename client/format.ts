// Ported from T3 Code (MIT, Copyright (c) 2026 T3 Tools Inc.): packages/shared/src/usageFormat.ts
import type { DayRange } from "./window.js";

const CURRENCY = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

const INTEGER = new Intl.NumberFormat("en-US");

const TOKEN_SUFFIXES = ["K", "M", "B", "T"] as const;

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

export function formatUsd(value: number): string {
  return CURRENCY.format(value);
}

export function formatCount(value: number): string {
  return INTEGER.format(Math.round(value));
}

function trim(value: number): string {
  const abs = Math.abs(value);
  const digits = abs >= 100 ? 0 : abs >= 10 ? 1 : 2;
  return value.toFixed(digits).replace(/\.0+$/, "");
}

export function formatTokens(value: number): string {
  if (Math.abs(Math.round(value)) < 1e3) return INTEGER.format(Math.round(value));
  let scaled = value / 1e3;
  let unit = 0;
  // Choose the unit after rounding, so 999,999 reads 1M rather than 1000K.
  while (Math.abs(Number(trim(scaled))) >= 1e3 && unit < TOKEN_SUFFIXES.length - 1) {
    scaled /= 1e3;
    unit += 1;
  }
  return `${trim(scaled)}${TOKEN_SUFFIXES[unit]}`;
}

/** "1 token", "2 tokens": a count that rounds to one reads singular. */
export function formatTokenCount(value: number): string {
  return `${formatTokens(value)} ${Math.round(value) === 1 ? "token" : "tokens"}`;
}

export function formatPercent(share: number, digits = 1): string {
  const percent = share * 100;
  const smallest = 10 ** -digits;
  if (percent > 0 && percent < smallest) return `<${smallest.toFixed(digits)}%`;
  // A share short of the whole must not round up to 100%, as a nonzero one must not read 0%.
  const largest = 100 - smallest;
  if (percent < 100 && percent > largest) return `>${largest.toFixed(digits)}%`;
  return `${percent.toFixed(digits)}%`;
}

/** `YYYY-MM-DD` → `Nov 20`. */
export function formatDayShort(day: string): string {
  const [, month, dayOfMonth] = day.split("-").map(Number);
  if (month === undefined || dayOfMonth === undefined) return day;
  return `${MONTHS[month - 1] ?? ""} ${dayOfMonth}`;
}

/** `YYYY-MM-DD` → `Nov 20, 2026`. */
export function formatDayLong(day: string): string {
  return `${formatDayShort(day)}, ${day.slice(0, 4)}`;
}

/** `YYYY-MM` → `Nov 2026`. */
export function formatMonth(month: string): string {
  return `${MONTHS[Number(month.slice(5, 7)) - 1] ?? ""} ${month.slice(0, 4)}`;
}

/** `Nov 28 – Dec 14`, or `Dec 14` for one day; years are named where a reader could take another. */
export function formatDayRange({ start, end }: DayRange, today: string): string {
  const years = Number(end.slice(0, 4)) - Number(start.slice(0, 4));
  const underOneYear = years === 0 || (years === 1 && start.slice(5) > end.slice(5));
  const clear = underOneYear && end.slice(0, 4) === today.slice(0, 4);
  const last = clear ? formatDayShort(end) : formatDayLong(end);
  if (start === end) return last;
  return `${clear || years === 0 ? formatDayShort(start) : formatDayLong(start)} – ${last}`;
}

export function formatShortTime(timestampMs: number): string {
  return new Date(timestampMs).toLocaleTimeString(undefined, {
    hour: "numeric",
    minute: "2-digit",
  });
}

/** `YYYY-MM-DDTHH` → `3 PM`. */
export function formatHourShort(bucket: string): string {
  const hour = Number(bucket.slice(11, 13));
  if (Number.isNaN(hour)) return bucket;
  const suffix = hour < 12 ? "AM" : "PM";
  return `${hour % 12 === 0 ? 12 : hour % 12} ${suffix}`;
}

/**
 * Dates the hours of a window over one day. A 24-hour window across spring-forward opens and closes
 * on the same wall hour, so those two get dates too.
 */
export function breakdownHourLabel(bucket: string, hours: readonly string[]): string {
  const first = hours[0];
  const last = hours.at(-1);
  if (first === undefined || last === undefined) return formatHourShort(bucket);
  const endsCollide = first !== last && formatHourShort(first) === formatHourShort(last);
  const isEnd = bucket === first || bucket === last;
  return hours.length > 24 || (endsCollide && isEnd)
    ? `${formatDayShort(bucket.slice(0, 10))}, ${formatHourShort(bucket)}`
    : formatHourShort(bucket);
}

export function formatMetric(metric: "cost" | "tokens", value: number): string {
  return metric === "cost" ? formatUsd(value) : formatTokens(value);
}

/** `windowPeriods` is every bucket of the window: a label repeated in it gets a date or a year. */
export function formatPeriod(
  resolution: "hour" | "day",
  period: string,
  windowPeriods: readonly string[] = [],
): string {
  if (resolution === "hour") return breakdownHourLabel(period, windowPeriods);
  return windowPeriods.length > 365 ? formatDayLong(period) : formatDayShort(period);
}
