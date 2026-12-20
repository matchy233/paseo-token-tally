import type { UsageBucket, UsageProvider, UsageSummaryInput } from "../shared/usage.js";

export type UsageRange = "24h" | "7d" | "30d" | "90d" | "1y" | "all";

export const RANGE_OPTIONS: readonly { readonly value: UsageRange; readonly label: string }[] = [
  { value: "24h", label: "Past 24h" },
  { value: "7d", label: "7 days" },
  { value: "30d", label: "30 days" },
  { value: "90d", label: "90 days" },
  { value: "1y", label: "1 year" },
  { value: "all", label: "All" },
];

const RANGE_DAYS: Record<Exclude<UsageRange, "24h" | "all">, number> = {
  "7d": 7,
  "30d": 30,
  "90d": 90,
  "1y": 365,
};

/** Early enough to include every transcript; servers scan only files that exist. */
const ALL_TIME_SINCE = "1970-01-01T00:00:00.000Z";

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

function allWindow(now: Date, timeZone: string): UsageWindow {
  return {
    input: {
      since: ALL_TIME_SINCE,
      until: now.toISOString(),
      resolution: "day",
      timeZone,
    },
    // The earliest day depends on the answer, so the all-time range fills its periods later.
    periods: [dayKey(wallTime(now.getTime(), timeZone))],
  };
}

export function usageWindow(range: UsageRange, now: Date, timeZone: string): UsageWindow {
  if (range === "24h") return hourWindow(now, timeZone);
  if (range === "all") return allWindow(now, timeZone);
  return dayWindow(RANGE_DAYS[range], now, timeZone);
}

function dayKeys(first: string, last: string): string[] {
  const start = Date.parse(`${first}T00:00:00.000Z`);
  const end = Date.parse(`${last}T00:00:00.000Z`);
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) return [last];
  const keys: string[] = [];
  for (let instant = start; instant <= end; instant += DAY_MS) {
    keys.push(new Date(instant).toISOString().slice(0, 10));
  }
  return keys;
}

/**
 * Every local day from the earliest visible bucket through today, oldest first. Used by the
 * all-time range so its series starts at real data instead of generating decades of empty days.
 */
export function allTimePeriods(
  buckets: readonly Pick<UsageBucket, "bucket" | "provider">[],
  visible: ReadonlySet<UsageProvider>,
  today: string,
): string[] {
  let earliest = today;
  for (const bucket of buckets) {
    if (!visible.has(bucket.provider)) continue;
    const day = bucket.bucket.slice(0, 10);
    if (day < earliest) earliest = day;
  }
  return dayKeys(earliest, today);
}

/** The same length of time that ends where `input` starts, for the period comparison. */
export function earlierWindow(input: UsageSummaryInput): UsageSummaryInput {
  const since = Date.parse(input.since);
  const length = Date.parse(input.until) - since;
  return { ...input, since: new Date(since - length).toISOString(), until: input.since };
}
