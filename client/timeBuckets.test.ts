import { describe, expect, it } from "vitest";
import { positiveBounds, rowExtremum } from "./timeBuckets.js";

describe("timeBuckets extrema", () => {
  it("computes peak and lowest across fractional positive values and handles empty/zero inputs", () => {
    expect(positiveBounds([])).toEqual({ peak: 0, lowest: 0 });
    expect(positiveBounds([0, -1])).toEqual({ peak: 0, lowest: 0 });

    const bounds = positiveBounds([0, 0.25, 0.75, 2]);
    expect(bounds).toEqual({ peak: 2, lowest: 0.25 });
    expect(rowExtremum(2, bounds)).toBe("peak");
    expect(rowExtremum(0.25, bounds)).toBe("lowest");
    expect(rowExtremum(0.75, bounds)).toBeNull();
    expect(rowExtremum(0, bounds)).toBeNull();
  });
});
