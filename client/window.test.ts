import { describe, expect, it } from "vitest";
import { UsageSummaryInput } from "../shared/usage.js";
import { usageWindow } from "./window.js";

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

  it("covers ninety days", () => {
    expect(usageWindow("90d", now, "UTC").periods).toHaveLength(90);
  });
});
