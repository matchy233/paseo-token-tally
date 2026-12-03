import { describe, expect, it } from "vitest";
import type { PeriodTotals } from "./aggregate.js";
import { aggregateWeekdays, periodWeekday, WEEKDAY_ORDER } from "./weekday.js";
import { bucketIdForKey, bucketItemKeys } from "./timeBuckets.js";

function dayPeriod(day: string, costUsd: number, totalTokens: number): PeriodTotals {
  return { period: day, costUsd, totalTokens, byProvider: {} };
}

describe("weekday parsing and aggregation", () => {
  it("parses calendar dates to Monday-first weekday IDs and rejects invalid or hourly keys", () => {
    expect(periodWeekday("2026-12-07")).toBe("mon");
    expect(periodWeekday("2026-12-08")).toBe("tue");
    expect(periodWeekday("2026-12-09")).toBe("wed");
    expect(periodWeekday("2026-12-10")).toBe("thu");
    expect(periodWeekday("2026-12-11")).toBe("fri");
    expect(periodWeekday("2026-12-12")).toBe("sat");
    expect(periodWeekday("2026-12-13")).toBe("sun");
    expect(periodWeekday("2026-02-30")).toBeNull();
    expect(periodWeekday("2026-12-07T09")).toBeNull();
  });

  it("aggregates multi-week daily periods into 7 Monday-first rows with accurate shares and peak ratios", () => {
    const summary = aggregateWeekdays(
      [
        dayPeriod("2026-11-30", 10, 100), // Mon
        dayPeriod("2026-12-07", 30, 300), // Mon
        dayPeriod("2026-12-09", 20, 200), // Wed
        dayPeriod("2026-12-13", 0, 400),  // Sun (zero cost)
      ],
      "cost",
    );
    expect(summary.total).toBe(60);
    expect(summary.peak).toBe(40);
    expect(summary.lowest).toBe(20);
    expect(summary.rows.map((row) => row.id)).toEqual([...WEEKDAY_ORDER]);
    const mon = summary.rows[0]!;
    expect(mon).toMatchObject({
      id: "mon",
      value: 40,
      costUsd: 40,
      totalTokens: 400,
      ratio: 1,
      extremum: "peak",
      periodKeys: ["2026-11-30", "2026-12-07"],
    });
    expect(mon.share).toBeCloseTo(40 / 60, 6);
    expect(summary.rows[2]).toMatchObject({
      id: "wed",
      value: 20,
      costUsd: 20,
      totalTokens: 200,
      ratio: 0.5,
      extremum: "lowest",
    });
    expect(summary.rows[6]).toMatchObject({ value: 0, costUsd: 0, totalTokens: 0, extremum: null });

    const fractional = aggregateWeekdays([dayPeriod("2026-12-08", 0.5, 50)], "cost");
    expect(bucketIdForKey(fractional.rows, "tue")).toBe("tue");
    expect(fractional.rows.every((row) => row.extremum === null)).toBe(true);

    // Bidirectional highlight mapping
    expect(bucketIdForKey(summary.rows, null)).toBeNull();
    expect(bucketIdForKey(summary.rows, "mon")).toBe("mon");
    expect(bucketIdForKey(summary.rows, "sun")).toBeNull();
    expect(bucketIdForKey(summary.rows, "2026-12-07")).toBe("mon");
    expect(bucketIdForKey(summary.rows, "2026-12-13")).toBeNull();
    expect([...bucketItemKeys(summary.rows, null)]).toEqual([]);
    expect([...bucketItemKeys(summary.rows, "mon")]).toEqual(["2026-11-30", "2026-12-07"]);
    expect([...bucketItemKeys(summary.rows, "2026-12-07")]).toEqual(["2026-12-07"]);
  });

  it("returns an empty summary when no daily period has positive metric value", () => {
    expect(aggregateWeekdays([dayPeriod("2026-12-07", 0, 0)], "cost")).toEqual({
      total: 0,
      peak: 0,
      lowest: 0,
      rows: [],
    });
  });
});
