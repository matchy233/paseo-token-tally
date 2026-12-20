import { describe, expect, it } from "vitest";
import { UsageSummaryInput } from "../shared/usage.js";
import { allTimePeriods, usageWindow, RANGE_OPTIONS } from "./window.js";

describe("usageWindow", () => {
  const now = new Date("2026-11-26T17:41:12Z");

  it("covers seven local days ending today", () => {
    const span = usageWindow("7d", now, "America/New_York");
    expect(span.input).toEqual({
      since: "2026-11-20T05:00:00.000Z",
      until: "2026-11-26T17:41:12.000Z",
      resolution: "day",
      timeZone: "America/New_York",
    });
    expect(span.periods).toEqual([
      "2026-11-20",
      "2026-11-21",
      "2026-11-22",
      "2026-11-23",
      "2026-11-24",
      "2026-11-25",
      "2026-11-26",
    ]);
    expect(UsageSummaryInput.safeParse(span.input).success).toBe(true);
  });

  it("starts at local midnight across a DST change", () => {
    const span = usageWindow("30d", now, "America/New_York");
    expect(span.periods).toHaveLength(30);
    expect(span.periods[0]).toBe("2026-10-28");
    expect(span.input.since).toBe("2026-10-28T04:00:00.000Z");
  });

  it("uses the zone's own date when it is already tomorrow there", () => {
    const span = usageWindow("7d", now, "Asia/Tokyo");
    expect(span.periods.at(-1)).toBe("2026-11-27");
    expect(span.input.since).toBe("2026-11-20T15:00:00.000Z");
  });

  it("covers 24 local hours ending with the current one", () => {
    const span = usageWindow("24h", now, "America/New_York");
    expect(span.input.resolution).toBe("hour");
    expect(span.input.since).toBe("2026-11-25T18:00:00.000Z");
    expect(span.input.until).toBe("2026-11-26T17:41:12.000Z");
    expect(span.periods).toHaveLength(24);
    expect(span.periods[0]).toBe("2026-11-25T13");
    expect(span.periods.at(-1)).toBe("2026-11-26T12");
  });

  it("covers ninety days and one year", () => {
    expect(usageWindow("90d", now, "UTC").periods).toHaveLength(90);
    expect(RANGE_OPTIONS.map((option) => option.value)).toEqual([
      "24h",
      "7d",
      "30d",
      "90d",
      "1y",
      "all",
    ]);
    const year = usageWindow("1y", now, "UTC");
    expect(year.input.resolution).toBe("day");
    expect(year.periods).toHaveLength(365);
    expect(year.periods.at(-1)).toBe("2026-11-26");
    expect(UsageSummaryInput.safeParse(year.input).success).toBe(true);
  });

  it("asks for all time from the beginning and fills days from the earliest visible bucket", () => {
    const span = usageWindow("all", now, "UTC");
    expect(span.input).toEqual({
      since: "1970-01-01T00:00:00.000Z",
      until: "2026-11-26T17:41:12.000Z",
      resolution: "day",
      timeZone: "UTC",
    });
    expect(span.periods).toEqual(["2026-11-26"]);
    expect(UsageSummaryInput.safeParse(span.input).success).toBe(true);

    const visible = new Set(["claude", "codex"] as const);
    const periods = allTimePeriods(
      [
        { provider: "claude", bucket: "2026-11-24" },
        { provider: "codex", bucket: "2026-10-01" },
        { provider: "pi", bucket: "2025-01-01" },
      ],
      visible,
      "2026-11-26",
    );
    expect(periods[0]).toBe("2026-10-01");
    expect(periods.at(-1)).toBe("2026-11-26");
    expect(periods).toHaveLength(57);
    expect(allTimePeriods([], visible, "2026-11-26")).toEqual(["2026-11-26"]);
  });
});
