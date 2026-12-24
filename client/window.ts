import type { UsageSummaryInput } from "../shared/usage.js";

export type UsageRange = "24h" | "7d" | "30d" | "90d";

export const RANGE_OPTIONS: readonly { readonly value: UsageRange; readonly label: string }[] = [
  { value: "24h", label: "Past 24h" },
  { value: "7d", label: "7 days" },
  { value: "30d", label: "30 days" },
  { value: "90d", label: "90 days" },
];

const RANGE_DAYS: Record<Exclude<UsageRange, "24h">, number> = { "7d": 7, "30d": 30, "90d": 90 };

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

export interface UsageWindow {
  readonly input: UsageSummaryInput;
  /** Every bucket key in the window, oldest first: `YYYY-MM-DD` or `YYYY-MM-DDTHH`. */
  readonly periods: readonly string[];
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

function hourWindow(now: Date, timeZone: string): UsageWindow {
  const current = startOfHour(now, timeZone);
  const since = current - 23 * HOUR_MS;
  const periods = new Set<string>();
  for (let index = 0; index < 24; index += 1) {
    periods.add(hourKey(wallTime(since + index * HOUR_MS, timeZone)));
  }
  return {
    input: {
      since: new Date(since).toISOString(),
      until: now.toISOString(),
      resolution: "hour",
      timeZone,
    },
    periods: [...periods],
  };
}

function dayWindow(days: number, now: Date, timeZone: string): UsageWindow {
  const today = wallTime(now.getTime(), timeZone);
  // Calendar arithmetic in UTC; subtracting fixed milliseconds would cross DST days wrongly.
  const todayUtc = Date.UTC(today.year, today.month - 1, today.day);
  const periods = Array.from({ length: days }, (_, index) =>
    new Date(todayUtc - (days - 1 - index) * DAY_MS).toISOString().slice(0, 10),
  );
  const since = startOfDay(periods[0]!, timeZone);
  return {
    input: {
      since: new Date(since).toISOString(),
      until: now.toISOString(),
      resolution: "day",
      timeZone,
    },
    periods,
  };
}

export function usageWindow(range: UsageRange, now: Date, timeZone: string): UsageWindow {
  return range === "24h" ? hourWindow(now, timeZone) : dayWindow(RANGE_DAYS[range], now, timeZone);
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
