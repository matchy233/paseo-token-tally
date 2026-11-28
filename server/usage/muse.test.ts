import { describe, expect, it } from "vitest";
import { museDirectories, museUsageFormat } from "./muse.js";

const entry = (event: object, over: object = {}) =>
  JSON.stringify({
    schema_version: 1,
    record_type: "event",
    payload_type: "runtime.session",
    payload_schema_version: 1,
    id: "e1",
    recorded_at: 1_795_000_000_000_000,
    stream: { kind: "session", id: "ms1" },
    payload: { event },
    ...over,
  });

const parse = (line: string) => museUsageFormat.parseLine(line, undefined);

describe("Muse usage", () => {
  it("reads a completed model call, taking the cache counters out of the input", () => {
    expect(
      parse(
        entry({
          kind: "model_completed",
          model: "muse-spark",
          usage: {
            input_tokens: 100,
            output_tokens: 20,
            cache_read_tokens: 30,
            cache_write_tokens: 10,
            reasoning_tokens: 5,
          },
        }),
      ),
    ).toEqual([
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
        reportedCostUsd: null,
        speed: "standard",
        dedupeKey: JSON.stringify(["muse", "e1"]),
      },
    ]);
  });

  it("takes the model from an object and dedupes copies by their source record", () => {
    const [record] = parse(
      entry(
        {
          kind: "automated_review_completed",
          model: { model_id: "muse-review" },
          usage: { input_tokens: 1 },
        },
        {
          payload_schema_version: 3,
          payload: {
            source_run_record_id: "run-9",
            event: {
              kind: "automated_review_completed",
              model: { model_id: "muse-review" },
              usage: { input_tokens: 1 },
            },
          },
        },
      ),
    );
    expect(record).toMatchObject({
      model: "muse-review",
      dedupeKey: JSON.stringify(["muse", "run-9"]),
    });
  });

  it("ignores other events, other schemas, empty usage and unreadable lines", () => {
    expect(parse("not json")).toEqual([]);
    expect(parse(entry({ kind: "model_started", model: "m", usage: { input_tokens: 5 } }))).toEqual(
      [],
    );
    expect(
      parse(
        entry(
          { kind: "model_completed", model: "m", usage: { input_tokens: 5 } },
          { schema_version: 2 },
        ),
      ),
    ).toEqual([]);
    expect(parse(entry({ kind: "model_completed", model: "m", usage: {} }))).toEqual([]);
  });

  it("looks in the data directory the muse binary defaults to", () => {
    expect(museDirectories({ XDG_DATA_HOME: "/d" }, "/h")).toEqual([
      expect.stringMatching(/[\\/]d[\\/]muse[\\/]sessions$/),
    ]);
    expect(museDirectories({}, "/h")).toEqual([
      expect.stringMatching(/[\\/]h[\\/]\.local[\\/]share[\\/]muse[\\/]sessions$/),
    ]);
  });
});
