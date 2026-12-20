import { describe, expect, it } from "vitest";
import {
  formatBalanceAmount,
  formatBalanceSummary,
  formatDuration,
  formatResetsIn,
} from "./limitsCopy.js";

const now = Date.parse("2026-09-03T12:00:00.000Z");
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

describe("formatDuration", () => {
  it("shows the two largest units, flooring each", () => {
    expect(formatDuration(5 * 24 * HOUR + 4 * HOUR + 59 * MINUTE)).toBe("5d 4h");
    expect(formatDuration(24 * HOUR)).toBe("1d 0h");
    expect(formatDuration(3 * HOUR + 40 * MINUTE + 59_000)).toBe("3h 40m");
    expect(formatDuration(HOUR)).toBe("1h 0m");
    expect(formatDuration(59 * MINUTE + 59_000)).toBe("59m");
  });

  it("reads a past instant as zero minutes", () => {
    expect(formatDuration(-HOUR)).toBe("0m");
  });
});

describe("formatResetsIn", () => {
  const at = (ms: number) => ({ resetsAt: new Date(now + ms).toISOString() });

  it("words a countdown in three styles", () => {
    expect(formatResetsIn(at(4 * HOUR + 5 * MINUTE), now)).toBe("resets in 4h 5m");
    expect(formatResetsIn(at(4 * HOUR + 5 * MINUTE), now, "in")).toBe("in 4h 5m");
    expect(formatResetsIn(at(4 * HOUR + 5 * MINUTE), now, "refill")).toBe("↻ 4h 5m");
  });

  it("says when the reset is due or imminent", () => {
    expect(formatResetsIn(at(0), now, "refill")).toBe("resets now");
    expect(formatResetsIn(at(-HOUR), now)).toBe("resets now");
    expect(formatResetsIn(at(30_000), now, "refill")).toBe("Resets momentarily");
  });

  it("has nothing to say without a reset clock", () => {
    expect(formatResetsIn({}, now)).toBeNull();
    expect(formatResetsIn({ resetsAt: "nonsense" }, now)).toBeNull();
  });
});

describe("formatBalanceAmount", () => {
  it("formats usd, credits, requests, and tokens with proper units", () => {
    expect(formatBalanceAmount(12.5, "usd")).toBe("$12.50");
    expect(formatBalanceAmount(1, "credits")).toBe("1 credit");
    expect(formatBalanceAmount(250.5, "credits")).toBe("250.5 credits");
    expect(formatBalanceAmount(1, "requests")).toBe("1 request");
    expect(formatBalanceAmount(1250, "requests")).toBe("1,250 requests");
    expect(formatBalanceAmount(1, "tokens")).toBe("1 token");
    expect(formatBalanceAmount(1_500_000, "tokens")).toBe("1.50M tokens");
  });
});

describe("formatBalanceSummary", () => {
  it("formats used / limit with clamped progress fraction for usd", () => {
    expect(
      formatBalanceSummary({
        id: "extra",
        label: "Extra usage",
        used: 12,
        remaining: 38,
        limit: 50,
        unit: "usd",
      }),
    ).toEqual({
      primary: "$12.00 / $50.00",
      secondary: "$38.00 left",
      usedFraction: 0.24,
    });
    expect(
      formatBalanceSummary({
        id: "over",
        label: "Over",
        used: 80,
        limit: 50,
        unit: "credits",
      }),
    ).toEqual({
      primary: "80 / 50 credits",
      secondary: null,
      usedFraction: 1,
    });
  });

  it("formats remaining-only balances without a progress bar", () => {
    expect(
      formatBalanceSummary({
        id: "cr",
        label: "Credits",
        remaining: 1200,
        unit: "credits",
      }),
    ).toEqual({
      primary: "1,200 credits left",
      secondary: null,
      usedFraction: null,
    });
    expect(
      formatBalanceSummary({
        id: "req",
        label: "Requests",
        used: 15,
        remaining: 85,
        limit: 0,
        unit: "requests",
      }),
    ).toEqual({
      primary: "85 requests left",
      secondary: "15 requests used",
      usedFraction: null,
    });
  });

  it("formats used-only and empty token balances cleanly", () => {
    expect(
      formatBalanceSummary({
        id: "tok",
        label: "Tokens",
        used: 2_500_000,
        unit: "tokens",
      }),
    ).toEqual({
      primary: "2.50M tokens used",
      secondary: null,
      usedFraction: null,
    });
    expect(
      formatBalanceSummary({
        id: "empty",
        label: "Empty",
        used: Number.NaN,
        remaining: null,
        limit: null,
        unit: "usd",
      }),
    ).toEqual({
      primary: "—",
      secondary: null,
      usedFraction: null,
    });
  });
});
