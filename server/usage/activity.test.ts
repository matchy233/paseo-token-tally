import { expect, it } from "vitest";
import { createActivityAggregator, estimatePayloadTokens } from "./activity.js";

it("adds up the durations it knows and counts how many there were", () => {
  const aggregator = createActivityAggregator({
    timeZone: "UTC",
    resolution: "day",
    sinceMs: Date.parse("2026-04-10T00:00:00Z"),
    untilMs: Date.parse("2026-04-11T00:00:00Z"),
  });
  const call = {
    provider: "opencode",
    timestampMs: Date.parse("2026-04-10T14:00:00Z"),
    sessionId: "s1",
    kind: "tool",
    name: "bash",
    calls: 1,
    errors: 0,
  } as const;
  aggregator.add({ ...call, durationMs: 300, dedupeKey: "k1" });
  aggregator.add({ ...call, dedupeKey: "k2" });
  expect(aggregator.finish()).toMatchObject([{ calls: 2, durationMs: 300, durationCount: 1 }]);
});

it("estimates a token for four characters of a payload, leaving out images", () => {
  const image = "x".repeat(40_000);
  expect(
    estimatePayloadTokens([
      { type: "text", text: "a".repeat(80) },
      { type: "image", data: image },
      `data:image/png;base64,${image}`,
    ]),
  ).toBe(25);
});
