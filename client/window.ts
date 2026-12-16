import type { UsageSummaryInput } from "../shared/usage.js";
import { english, type MessageKey, type Translate } from "./translations.js";

export type UsageRange = "24h" | "7d" | "30d" | "90d";

const RANGE_LABEL_KEYS: Readonly<Record<UsageRange, MessageKey>> = {
  "24h": "range.24h",
  "7d": "range.7d",
  "30d": "range.30d",
  "90d": "range.90d",
};

export const RANGE_VALUES: readonly UsageRange[] = ["24h", "7d", "30d", "90d"];

export function rangeOptions(
  t: Translate = english,
): readonly { readonly value: UsageRange; readonly label: string }[] {
  return RANGE_VALUES.map((value) => ({ value, label: t(RANGE_LABEL_KEYS[value]) }));
}

const RANGE_DAYS: Record<Exclude<UsageRange, "24h">, number> = { "7d": 7, "30d": 30, "90d": 90 };

const HOUR_MS = 3_600_000;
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
    hourCycle: "h23",
  }).formatToParts(new Date(instant));
  const part = (type: string) => Number(parts.find((entry) => entry.type === type)?.value);
  return { year: part("year"), month: part("month"), day: part("day"), hour: part("hour") % 24 };
}

function wallAsUtc({ year, month, day, hour }: WallTime): number {
  return Date.UTC(year, month - 1, day, hour);
}

/** The instant a wall-clock hour starts in `timeZone`. */
function zonedToInstant(wall: WallTime, timeZone: string): number {
  const guess = wallAsUtc(wall);
  const first = guess - (wallAsUtc(wallTime(guess, timeZone)) - guess);
  return guess - (wallAsUtc(wallTime(first, timeZone)) - first);
}

const pad = (value: number) => String(value).padStart(2, "0");

function dayKey({ year, month, day }: WallTime): string {
  return `${year}-${pad(month)}-${pad(day)}`;
}

function hourKey(wall: WallTime): string {
  return `${dayKey(wall)}T${pad(wall.hour)}`;
}

function hourWindow(now: Date, timeZone: string): UsageWindow {
  const current = zonedToInstant(wallTime(now.getTime(), timeZone), timeZone);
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
  const [year, month, day] = (periods[0] ?? "").split("-").map(Number);
  const since = zonedToInstant(
    { year: year ?? today.year, month: month ?? today.month, day: day ?? today.day, hour: 0 },
    timeZone,
  );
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

/** The same length of time that ends where `input` starts, for the period comparison. */
export function earlierWindow(input: UsageSummaryInput): UsageSummaryInput {
  const since = Date.parse(input.since);
  const length = Date.parse(input.until) - since;
  return { ...input, since: new Date(since - length).toISOString(), until: input.since };
}
