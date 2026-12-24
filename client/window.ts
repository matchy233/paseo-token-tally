import type { UsageSummaryInput } from "../shared/usage.js";

export type PresetRange = "24h" | "7d" | "30d" | "90d";

/** `YYYY-MM-DD` in the viewer's time zone, both days included. */
export interface DayRange {
  readonly start: string;
  readonly end: string;
}

export type UsageRange = PresetRange | DayRange;

export const RANGE_OPTIONS: readonly { readonly value: PresetRange; readonly label: string }[] = [
  { value: "24h", label: "Past 24h" },
  { value: "7d", label: "7 days" },
  { value: "30d", label: "30 days" },
  { value: "90d", label: "90 days" },
];

/** Equal for equal ranges, also when the settings were read again and gave a new object. */
export function rangeKey(range: UsageRange): string {
  return typeof range === "string" ? range : `${range.start}:${range.end}`;
}

const RANGE_DAYS: Record<Exclude<PresetRange, "24h">, number> = { "7d": 7, "30d": 30, "90d": 90 };
const MAX_HOURLY_DAYS = 2;

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

export interface UsageWindow {
  readonly input: UsageSummaryInput;
  /** Every bucket key in the window, oldest first: `YYYY-MM-DD` or `YYYY-MM-DDTHH`. */
  readonly periods: readonly string[];
  /** Today counts in full, so the numbers hold until midnight. */
  readonly historyDays: {
    /** The whole days of history the window needs. */
    readonly shown: number;
    /** The same with the period before it, see `earlierWindow`. */
    readonly compared: number;
  };
}

interface WallTime {
  readonly year: number;
  readonly month: number;
  readonly day: number;
  readonly hour: number;
  readonly minute: number;
}

export function localTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
}

function wallTime(instant: number, timeZone: string): WallTime {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(new Date(instant));
  const part = (type: string) => Number(parts.find((entry) => entry.type === type)?.value);
  return {
    year: part("year"),
    month: part("month"),
    day: part("day"),
    hour: part("hour") % 24,
    minute: part("minute"),
  };
}

function wallAsUtc({ year, month, day, hour, minute }: WallTime): number {
  return Date.UTC(year, month - 1, day, hour, minute);
}

/** Midnight in `timeZone`, or the first instant after it when clocks skip midnight. */
function startOfDay(day: string, timeZone: string): number {
  const midnight = Date.parse(day);
  const wall = (instant: number) => wallAsUtc(wallTime(instant, timeZone));
  const first = midnight - (wall(midnight) - midnight);
  const second = midnight - (wall(first) - first);
  return wall(second) === midnight ? second : Math.max(first, second);
}

function startOfHour(now: Date, timeZone: string): number {
  const minutes = Math.floor(now.getTime() / MINUTE_MS);
  return (minutes - wallTime(now.getTime(), timeZone).minute) * MINUTE_MS;
}

const pad = (value: number) => String(value).padStart(2, "0");

function dayKey({ year, month, day }: WallTime): string {
  return `${year}-${pad(month)}-${pad(day)}`;
}

function hourKey(wall: WallTime): string {
  return `${dayKey(wall)}T${pad(wall.hour)}`;
}

export function localDay(now: Date, timeZone: string): string {
  return dayKey(wallTime(now.getTime(), timeZone));
}

/** Calendar arithmetic in UTC; adding fixed milliseconds to an instant would cross DST days wrongly. */
export function addDays(day: string, count: number): string {
  return new Date(Date.parse(day) + count * DAY_MS).toISOString().slice(0, 10);
}

function hoursBetween(since: number, until: number, timeZone: string): string[] {
  const hours = new Set<string>();
  for (let at = since; at < until; at += HOUR_MS) hours.add(hourKey(wallTime(at, timeZone)));
  return [...hours];
}

export function daysOf({ start, end }: DayRange): string[] {
  const days: string[] = [];
  for (let day = start; day <= end; day = addDays(day, 1)) days.push(day);
  return days;
}

function hourWindow(now: Date, timeZone: string): UsageWindow {
  const current = startOfHour(now, timeZone);
  const since = current - 23 * HOUR_MS;
  return {
    input: {
      since: new Date(since).toISOString(),
      until: now.toISOString(),
      resolution: "hour",
      timeZone,
    },
    periods: hoursBetween(since, current + HOUR_MS, timeZone),
    historyDays: { shown: 1, compared: 2 },
  };
}

function dayWindow({ start, end }: DayRange, now: Date, timeZone: string): UsageWindow {
  const today = localDay(now, timeZone);
  const first = start < today ? start : today;
  const last = end < today ? end : today;
  const days = daysOf({ start: first, end: last });
  const since = startOfDay(first, timeZone);
  const until = Math.min(now.getTime(), startOfDay(addDays(last, 1), timeZone));
  const hourly = days.length <= MAX_HOURLY_DAYS;
  const shown = daysOf({ start: first, end: today }).length;
  return {
    input: {
      since: new Date(since).toISOString(),
      until: new Date(until).toISOString(),
      resolution: hourly ? "hour" : "day",
      timeZone,
    },
    periods: hourly ? hoursBetween(since, until, timeZone) : days,
    historyDays: { shown, compared: shown + days.length },
  };
}

/** The days a range covers; the past 24 hours reach back into yesterday. */
export function rangeDays(range: UsageRange, now: Date, timeZone: string): DayRange {
  if (typeof range !== "string") return range;
  const today = localDay(now, timeZone);
  return { start: addDays(today, range === "24h" ? -1 : 1 - RANGE_DAYS[range]), end: today };
}

export function usageWindow(range: UsageRange, now: Date, timeZone: string): UsageWindow {
  return range === "24h"
    ? hourWindow(now, timeZone)
    : dayWindow(rangeDays(range, now, timeZone), now, timeZone);
}

/**
 * The same length of time that ends where `input` starts, for the period comparison. Whole minutes,
 * so machines asked for the same range moments apart are compared over one window.
 */
export function earlierWindow(input: UsageSummaryInput): UsageSummaryInput {
  const since = Date.parse(input.since);
  const length = Math.ceil((Date.parse(input.until) - since) / MINUTE_MS) * MINUTE_MS;
  return { ...input, since: new Date(since - length).toISOString(), until: input.since };
}
