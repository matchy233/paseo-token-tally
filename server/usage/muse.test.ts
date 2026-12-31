import { expect, it } from "vitest";
import { museUsageFormat } from "./muse.js";
import { readLines } from "./transcripts.fixtures.js";

it("reads a completed answer, taking the cache out of its input", () => {
  const usage = {
    input_tokens: 100,
    output_tokens: 20,
    cache_read_tokens: 30,
    cache_write_tokens: 10,
    reasoning_tokens: 5,
  };
  const line = {
    schema_version: 1,
    record_type: "event",
    payload_type: "runtime.session",
    payload_schema_version: 1,
    id: "e1",
    recorded_at: 1_795_000_000_000_000,
    stream: { kind: "session", id: "ms1" },
    payload: { event: { kind: "model_completed", model: "muse-spark", usage } },
  };
  expect(readLines(museUsageFormat, [line]).records).toMatchObject([
    {
      provider: "muse",
      timestampMs: 1_795_000_000_000,
      model: "muse-spark",
      sessionId: "ms1",
      totals: {
        uncachedInputTokens: 60,
        cachedInputTokens: 30,
        cacheCreationTokens: 10,
        outputTokens: 20,
        reasoningTokens: 5,
      },
    },
  ]);
});
