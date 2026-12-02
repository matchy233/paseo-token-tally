import { describe, expect, it } from "vitest";
import type { PeriodTotals } from "./aggregate.js";
import {
  aggregateDayparts,
  canStepDaypartBoundary,
  DAYPART_ORDER,
  daypartForHour,
  daypartRanges,
  DEFAULT_DAYPARTS,
  formatHour,
  isValidDaypartBoundaries,
  periodHour,
  sameDaypartBoundaries,
  stepDaypartBoundary,
} from "./dayparts.js";

function hourPeriod(hour: number, costUsd: number, totalTokens: number): PeriodTotals {
  const hh = String(hour).padStart(2, "0");
  return { period: `2026-12-02T${hh}`, costUsd, totalTokens, byProvider: {} };
}

describe("daypart boundaries and stepping", () => {
  it("validates default and midnight-wrapping boundaries and rejects gaps or overlaps", () => {
    expect(isValidDaypartBoundaries(DEFAULT_DAYPARTS)).toBe(true);
    expect(
      isValidDaypartBoundaries({ morning: 7, afternoon: 13, evening: 18, night: 22 }),
    ).toBe(true);
    expect(
      isValidDaypartBoundaries({ morning: 6, afternoon: 6, evening: 18, night: 0 }),
    ).toBe(false);
    expect(
      isValidDaypartBoundaries({ morning: 14, afternoon: 12, evening: 18, night: 0 }),
    ).toBe(false);
    expect(
      isValidDaypartBoundaries({ morning: -1, afternoon: 12, evening: 18, night: 0 }),
    ).toBe(false);
    expect(
      isValidDaypartBoundaries({ morning: 6.5, afternoon: 12, evening: 18, night: 0 }),
    ).toBe(false);
  });

  it("formats ranges across midnight and always sums to 24 hours", () => {
    const wrapped = daypartRanges({ morning: 7, afternoon: 13, evening: 18, night: 22 });
    expect(wrapped.map((range) => range.rangeLabel)).toEqual([
      "07:00–13:00",
      "13:00–18:00",
      "18:00–22:00",
      "22:00–07:00",
    ]);
    expect(wrapped.reduce((sum, range) => sum + range.durationHours, 0)).toBe(24);
    expect(formatHour(0)).toBe("00:00");
    expect(formatHour(23)).toBe("23:00");

    // Invalid input falls back to defaults rather than crashing.
    expect(
      daypartRanges({ morning: 12, afternoon: 12, evening: 12, night: 12 }).map((r) => r.startHour),
    ).toEqual([6, 12, 18, 0]);
  });

  it("steps boundaries cleanly across midnight while preserving at least 1 hour per daypart", () => {
    expect(canStepDaypartBoundary(DEFAULT_DAYPARTS, "night", -1)).toBe(true);
    const earlierNight = stepDaypartBoundary(DEFAULT_DAYPARTS, "night", -1);
    expect(earlierNight.night).toBe(23);
    expect(sameDaypartBoundaries(earlierNight, DEFAULT_DAYPARTS)).toBe(false);

    const squeezed = { morning: 6, afternoon: 7, evening: 18, night: 0 };
    expect(canStepDaypartBoundary(squeezed, "morning", 1)).toBe(false);
    expect(stepDaypartBoundary(squeezed, "morning", 1)).toEqual(squeezed);
    expect(canStepDaypartBoundary(squeezed, "afternoon", -1)).toBe(false);
    expect(canStepDaypartBoundary(squeezed, "afternoon", 1)).toBe(true);
  });
});

describe("hour parsing and daypart aggregation", () => {
  it("parses valid hourly keys and rejects daily or malformed keys", () => {
    expect(periodHour("2026-12-02T00")).toBe(0);
    expect(periodHour("2026-12-02T23")).toBe(23);
    expect(periodHour("2026-12-02T24")).toBeNull();
    expect(periodHour("2026-12-02")).toBeNull();
  });

  it("classifies every hour 0..23 consistently including midnight-wrapping Night", () => {
    const custom = { morning: 7, afternoon: 13, evening: 18, night: 22 };
    expect(daypartForHour(22, custom)).toBe("night");
    expect(daypartForHour(23, custom)).toBe("night");
    expect(daypartForHour(0, custom)).toBe("night");
    expect(daypartForHour(6, custom)).toBe("night");
    expect(daypartForHour(7, custom)).toBe("morning");
    expect(daypartForHour(13, custom)).toBe("afternoon");
    expect(daypartForHour(18, custom)).toBe("evening");
    expect(daypartForHour(21, custom)).toBe("evening");
  });

  it("aggregates positive hourly periods into chronological dayparts and records member periodKeys", () => {
    const periods = [
      hourPeriod(2, 10, 100),
      hourPeriod(8, 25, 250),
      hourPeriod(10, 15, 150),
      hourPeriod(15, 0, 500), // unpriced in cost view
      hourPeriod(23, 50, 500),
    ];
    const cost = aggregateDayparts(periods, DEFAULT_DAYPARTS, "cost");
    expect(cost.map((entry) => entry.id)).toEqual([...DAYPART_ORDER]);
    expect(cost.find((entry) => entry.id === "morning")).toMatchObject({
      value: 40,
      costUsd: 40,
      totalTokens: 400,
      periodKeys: ["2026-12-02T08", "2026-12-02T10"],
    });
    expect(cost.find((entry) => entry.id === "afternoon")).toMatchObject({
      value: 0,
      costUsd: 0,
      totalTokens: 0,
    });
    expect(cost.find((entry) => entry.id === "evening")).toMatchObject({
      value: 50,
      costUsd: 50,
      totalTokens: 500,
      periodKeys: ["2026-12-02T23"],
    });
    expect(cost.find((entry) => entry.id === "night")).toMatchObject({
      value: 10,
      costUsd: 10,
      totalTokens: 100,
      periodKeys: ["2026-12-02T02"],
    });

    // Shifting Night to start at 22:00 moves 23:00 from Evening into Night.
    const nightOwl = aggregateDayparts(
      periods,
      { morning: 6, afternoon: 12, evening: 18, night: 22 },
      "cost",
    );
    expect(nightOwl.find((entry) => entry.id === "evening")?.value).toBe(0);
    expect(nightOwl.find((entry) => entry.id === "night")).toMatchObject({
      value: 60,
      periodKeys: ["2026-12-02T02", "2026-12-02T23"],
    });
  });
});
