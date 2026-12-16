// Ported from T3 Code (MIT, Copyright (c) 2026 T3 Tools Inc.): packages/shared/src/usageFormat.ts
import { english, type Translate } from "./translations.js";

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
export function formatTokenCount(value: number, t: Translate = english): string {
  return t("format.tokenCount", { value: formatTokens(value), count: Math.round(value) });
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

function isChinese(locale: string): boolean {
  return locale.toLowerCase().startsWith("zh");
}

/** `YYYY-MM-DD` → `Nov 20`, or `11月20日` in Chinese. */
export function formatDayShort(day: string, locale = "en"): string {
  const [, month, dayOfMonth] = day.split("-").map(Number);
  if (month === undefined || dayOfMonth === undefined) return day;
  return isChinese(locale)
    ? `${month}月${dayOfMonth}日`
    : `${MONTHS[month - 1] ?? ""} ${dayOfMonth}`;
}

/** `YYYY-MM-DDTHH` → `3 PM`, or `15:00` in Chinese. */
export function formatHourShort(bucket: string, locale = "en"): string {
  const hour = Number(bucket.slice(11, 13));
  if (Number.isNaN(hour)) return bucket;
  if (isChinese(locale)) return `${String(hour).padStart(2, "0")}:00`;
  const suffix = hour < 12 ? "AM" : "PM";
  return `${hour % 12 === 0 ? 12 : hour % 12} ${suffix}`;
}

// A 24-hour window across spring-forward opens and closes on the same wall hour; date those two rows.
export function breakdownHourLabel(
  bucket: string,
  hours: readonly string[],
  locale = "en",
): string {
  const first = hours[0];
  const last = hours.at(-1);
  if (first === undefined || last === undefined) return formatHourShort(bucket, locale);
  const endsCollide =
    first !== last && formatHourShort(first, locale) === formatHourShort(last, locale);
  const isEnd = bucket === first || bucket === last;
  if (!endsCollide || !isEnd) return formatHourShort(bucket, locale);
  const day = formatDayShort(bucket.slice(0, 10), locale);
  const hour = formatHourShort(bucket, locale);
  return isChinese(locale) ? `${day} ${hour}` : `${day}, ${hour}`;
}

export function formatMetric(metric: "cost" | "tokens", value: number): string {
  return metric === "cost" ? formatUsd(value) : formatTokens(value);
}

/** `windowPeriods` is every bucket of the window, so the two ends of a repeated hour get dates. */
export function formatPeriod(
  resolution: "hour" | "day",
  period: string,
  windowPeriods: readonly string[] = [],
  locale = "en",
): string {
  return resolution === "hour"
    ? breakdownHourLabel(period, windowPeriods, locale)
    : formatDayShort(period, locale);
}
