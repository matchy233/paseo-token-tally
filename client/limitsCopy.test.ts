import { describe, expect, it } from "vitest";
import { formatDuration, formatResetsIn } from "./limitsCopy.js";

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
