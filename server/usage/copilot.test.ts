import { describe, expect, it } from "vitest";
import { copilotDirectory, copilotUsageFormat } from "./copilot.js";
import { readLines } from "./transcripts.fixtures.js";

const parseCopilotLines = (lines: string[]) => readLines(copilotUsageFormat, lines).records;

const start = (cwd = "/work") =>
  JSON.stringify({
    type: "session.start",
    timestamp: "2026-11-27T10:00:00.000Z",
    data: { sessionId: "cs1", context: { cwd } },
  });

const usage = (over: object = {}) =>
  JSON.stringify({
    type: "session.usage_record",
    id: "evt1",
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

describe("Copilot CLI usage", () => {
  it("reads a usage record, taking cache reads/writes out of total inputTokens", () => {
    expect(parseCopilotLines([start(), usage()])).toEqual([
      {
        provider: "copilot",
        timestampMs: Date.parse("2026-11-27T10:01:00.000Z"),
        model: "gpt-6-luna",
        sessionId: "cs1",
        cwd: "/work",
        totals: {
          uncachedInputTokens: 30,
          cachedInputTokens: 30,
          cacheCreationTokens: 40,
          outputTokens: 20,
          reasoningTokens: 5,
        },
        reportedCostUsd: null,
        speed: "standard",
        dedupeKey: "copilot:evt1",
      },
    ]);
  });

  it("skips zero-token records and unreadable lines, and clamps inconsistent cache totals", () => {
    expect(
      parseCopilotLines([
        usage({ inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 }),
        "not json",
      ]),
    ).toEqual([]);
    expect(parseCopilotLines([start(), usage({ inputTokens: 10, cacheReadTokens: 40 })])).toMatchObject([
      { totals: { uncachedInputTokens: 0, cachedInputTokens: 40 } },
    ]);
  });

  it("uses sourceSessionId from the accounting data when no session header was seen", () => {
    const [record] = parseCopilotLines([usage({ accounting: { sourceSessionId: "from-usage" } })]);
    expect(record).toMatchObject({ sessionId: "from-usage" });
    expect(record?.cwd).toBeUndefined();
  });

  it("prefers accounting.usageId over entry.id so replayed events share one dedupe key", () => {
    const first = JSON.stringify({
      type: "session.usage_record",
      id: "evt-1",
      timestamp: "2026-11-27T10:01:00.000Z",
      data: {
        usage: {
          model: "gpt-6-luna",
          inputTokens: 100,
          outputTokens: 20,
          accounting: { sourceSessionId: "cs1", usageId: "usage-abc" },
        },
      },
    });
    const replay = JSON.stringify({
      type: "session.usage_record",
      id: "evt-2",
      timestamp: "2026-11-27T10:01:05.000Z",
      data: {
        usage: {
          model: "gpt-6-luna",
          inputTokens: 100,
          outputTokens: 20,
          accounting: { sourceSessionId: "cs1", usageId: "usage-abc" },
        },
      },
    });
    const records = parseCopilotLines([start(), first, replay]);
    expect(records.map((r) => r.dedupeKey)).toEqual(["copilot:usage-abc", "copilot:usage-abc"]);
  });

  it("looks in COPILOT_HOME, then ~/.copilot/session-state", () => {
    expect(copilotDirectory({ COPILOT_HOME: "/c" }, "/home/u")).toMatch(/[\\/]c[\\/]session-state$/);
    expect(copilotDirectory({}, "/home/u")).toMatch(
      /[\\/]home[\\/]u[\\/]\.copilot[\\/]session-state$/,
    );
  });
});
