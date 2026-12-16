import { describe, expect, it } from "vitest";
import { usageWindow } from "./window.js";
import {
  formatCount,
  formatDayShort,
  breakdownHourLabel,
  formatHourShort,
  formatPercent,
  formatTokenCount,
  formatTokens,
  formatUsd,
} from "./format.js";

describe("formatUsd", () => {
  it("uses two decimals and thousands separators", () => {
    expect(formatUsd(501.57)).toBe("$501.57");
    expect(formatUsd(4022.666)).toBe("$4,022.67");
    expect(formatUsd(0)).toBe("$0.00");
  });
});

describe("formatTokens", () => {
  it("keeps small values whole", () => {
    expect(formatTokens(0)).toBe("0");
    expect(formatTokens(999.4)).toBe("999");
  });

  it("shows three significant digits with a suffix", () => {
    expect(formatTokens(1_150_000_000)).toBe("1.15B");
    expect(formatTokens(20_300_000)).toBe("20.3M");
    expect(formatTokens(5_500_000)).toBe("5.50M");
    expect(formatTokens(800_000_000)).toBe("800M");
    expect(formatTokens(526_000)).toBe("526K");
  });

  it("picks the unit after rounding", () => {
    expect(formatTokens(999_999)).toBe("1M");
    expect(formatTokens(1000)).toBe("1K");
  });

  it("stops at trillions", () => {
    expect(formatTokens(5e15)).toBe("5000T");
  });
});

describe("formatPercent", () => {
  it("formats a share with one decimal", () => {
    expect(formatPercent(0.821)).toBe("82.1%");
    expect(formatPercent(0)).toBe("0.0%");
  });

  it("marks tiny non-zero shares", () => {
    expect(formatPercent(0.0001)).toBe("<0.1%");
    expect(formatPercent(0.001)).toBe("0.1%");
  });

  it("keeps a share short of the whole below 100%", () => {
    expect(formatPercent(0.9996)).toBe(">99.9%");
    expect(formatPercent(0.999)).toBe("99.9%");
    expect(formatPercent(1)).toBe("100.0%");
  });
});

describe("breakdownHourLabel", () => {
  it("dates the repeated wall hour on either side of a spring-forward day", () => {
    const hours = usageWindow("24h", new Date("2026-03-08T14:30:00Z"), "America/New_York").periods;
    expect([hours[0], hours.at(-1)]).toEqual(["2026-03-07T10", "2026-03-08T10"]);
    expect(breakdownHourLabel("2026-03-07T10", hours)).toBe("Mar 7, 10 AM");
    expect(breakdownHourLabel("2026-03-08T10", hours)).toBe("Mar 8, 10 AM");
    expect(breakdownHourLabel("2026-03-07T11", hours)).toBe("11 AM");
  });

  it("reads a bare hour without a window or with a single bucket", () => {
    expect(breakdownHourLabel("2026-03-07T10", [])).toBe("10 AM");
    expect(breakdownHourLabel("2026-03-07T10", ["2026-03-07T10"])).toBe("10 AM");
    expect(breakdownHourLabel("2026-03-07T10", ["2026-03-07T10", "2026-03-08T10"])).toBe(
      "Mar 7, 10 AM",
    );
  });

  it("keeps hour-only labels when the window's ends differ", () => {
    const hours = usageWindow("24h", new Date("2026-03-10T14:30:00Z"), "America/New_York").periods;
    expect(hours.map((hour) => breakdownHourLabel(hour, hours))).toEqual(
      hours.map((hour) => formatHourShort(hour)),
    );
  });
});

describe("formatTokenCount", () => {
  it("says one token, not 1 tokens", () => {
    expect(formatTokenCount(1)).toBe("1 token");
    expect(formatTokenCount(0.6)).toBe("1 token");
    expect(formatTokenCount(0)).toBe("0 tokens");
    expect(formatTokenCount(2)).toBe("2 tokens");
    expect(formatTokenCount(1_500_000)).toBe("1.50M tokens");
  });
});

describe("formatCount", () => {
  it("rounds and groups", () => {
    expect(formatCount(1203.4)).toBe("1,203");
  });
});

describe("formatDayShort", () => {
  it("names the month", () => {
    expect(formatDayShort("2026-11-20")).toBe("Nov 20");
    expect(formatDayShort("2026-01-05")).toBe("Jan 5");
  });

  it("returns what it cannot parse", () => {
    expect(formatDayShort("2026-11")).toBe("2026-11");
  });
});

describe("formatHourShort", () => {
  it("shows a 12-hour clock label", () => {
    expect(formatHourShort("2026-11-26T00")).toBe("12 AM");
    expect(formatHourShort("2026-11-26T11")).toBe("11 AM");
    expect(formatHourShort("2026-11-26T12")).toBe("12 PM");
    expect(formatHourShort("2026-11-26T15")).toBe("3 PM");
  });
});
