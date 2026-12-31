import { expect, it } from "vitest";
import { copilotUsageFormat } from "./copilot.js";
import { readLines, usageRecord } from "./transcripts.fixtures.js";

const start = {
  type: "session.start",
  timestamp: "2026-11-27T10:00:00.000Z",
  data: { sessionId: "cs1", context: { cwd: "/work" } },
};
const used = (over: object = {}, id = "evt1") => ({
  type: "session.usage_record",
  id,
  timestamp: "2026-11-27T10:01:00.000Z",
  data: {
    usage: {
      model: "gpt-6-luna",
      inputTokens: 100,
      outputTokens: 20,
      cacheReadTokens: 30,
      cacheWriteTokens: 40,
      reasoningTokens: 5,
      accounting: { sourceSessionId: "cs1" },
      cost: 1,
      ...over,
    },
  },
});
const recordsOf = (...lines: unknown[]) => readLines(copilotUsageFormat, lines).records;

it("takes what was read from and written to the cache out of the input", () => {
  expect(recordsOf(start, used())).toEqual([
    usageRecord([30, 30, 40, 20, 5], {
      provider: "copilot",
      timestampMs: Date.parse("2026-11-27T10:01:00.000Z"),
      model: "gpt-6-luna",
      sessionId: "cs1",
      cwd: "/work",
      dedupeKey: "copilot:evt1",
    }),
  ]);
  expect(recordsOf(used({ inputTokens: 10 }))).toMatchObject([
    { totals: { uncachedInputTokens: 0, cachedInputTokens: 30 } },
  ]);
});

it("skips records without tokens and lines that are no JSON", () => {
  const nothing = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 };
  expect(recordsOf(used(nothing), "not json")).toEqual([]);
});

it("takes the session from the record where the file has not named it", () => {
  const [record] = recordsOf(used({ accounting: { sourceSessionId: "from-usage" } }));
  expect(record).toMatchObject({ sessionId: "from-usage" });
  expect(record?.cwd).toBeUndefined();
});

it("gives a replayed event the key of the usage it repeats", () => {
  const replayed = { accounting: { sourceSessionId: "cs1", usageId: "abc" } };
  const records = recordsOf(start, used(replayed), used(replayed, "evt2"));
  expect(records.map(({ dedupeKey }) => dedupeKey)).toEqual(["copilot:abc", "copilot:abc"]);
});
