import { describe, expect, it } from "vitest";
import { grokDirectories, parseGrokLine } from "./grok.js";

const turn = (usage: object, extra: object = {}) =>
  JSON.stringify({
    params: {
      sessionId: "g1",
      _meta: { agentTimestampMs: 1_795_000_000_000 },
      update: { sessionUpdate: "turn_completed", prompt_id: "p1", usage },
      ...extra,
    },
  });

describe("Grok usage", () => {
  it("reads a turn without per-model usage as one record of model grok", () => {
    expect(
      parseGrokLine(
        turn({
          inputTokens: 100,
          outputTokens: 20,
          cachedReadTokens: 30,
          cacheCreationTokens: 10,
          reasoningTokens: 5,
          costUsdTicks: 5_000_000_000,
        }),
      ),
    ).toEqual([
      {
        provider: "grok",
        timestampMs: 1_795_000_000_000,
        model: "grok",
        sessionId: "g1",
        totals: {
          uncachedInputTokens: 60,
          cachedInputTokens: 30,
          cacheCreationTokens: 10,
          outputTokens: 20,
          reasoningTokens: 5,
        },
        reportedCostUsd: 0.5,
        speed: "standard",
        dedupeKey: "g1:p1:1795000000000:grok",
      },
    ]);
  });

  it("splits a turn by model and shares the cost no model priced itself", () => {
    const records = parseGrokLine(
      turn({
        inputTokens: 300,
        outputTokens: 100,
        costUsdTicks: 30_000_000_000,
        modelUsage: {
          "grok-a": { inputTokens: 100, outputTokens: 0, costUsdTicks: 10_000_000_000 },
          "grok-b": { inputTokens: 100, outputTokens: 0 },
          "grok-c": { inputTokens: 100, outputTokens: 0 },
        },
      }),
    );
    expect(records.map((record) => [record.model, record.reportedCostUsd])).toEqual([
      ["grok-a", 1],
      ["grok-b", 1],
      ["grok-c", 1],
    ]);
  });

  it("carries each model's call count so context tiers compare one call's prompt", () => {
    const records = parseGrokLine(
      turn({
        inputTokens: 300,
        outputTokens: 100,
        modelCalls: 4,
        modelUsage: {
          "grok-a": { inputTokens: 200, outputTokens: 100, modelCalls: 3 },
          "grok-b": { inputTokens: 100, outputTokens: 0 },
        },
      }),
    );
    // The turn's own count only stands in for a turn with one model.
    expect(records.map((record) => [record.model, record.modelCalls])).toEqual([
      ["grok-a", 3],
      ["grok-b", undefined],
    ]);
  });

  it("carries the turn's call count when no model reports its own", () => {
    const [record] = parseGrokLine(
      turn({ inputTokens: 100, outputTokens: 20, modelCalls: 10 }),
    );
    expect(record?.modelCalls).toBe(10);
    expect(parseGrokLine(turn({ inputTokens: 100, outputTokens: 20 }))[0]?.modelCalls).toBe(
      undefined,
    );
  });

  it("dates a turn by the line's own timestamp when the agent gave none, in seconds or ms", () => {
    const line = (timestamp: number) =>
      JSON.stringify({
        timestamp,
        params: {
          sessionId: "g1",
          update: { sessionUpdate: "turn_completed", usage: { inputTokens: 1 } },
        },
      });
    expect(parseGrokLine(line(1_795_000_000))[0]?.timestampMs).toBe(1_795_000_000_000);
    expect(parseGrokLine(line(1_795_000_000_000))[0]?.timestampMs).toBe(1_795_000_000_000);
  });

  it("ignores other updates, empty turns and unreadable lines", () => {
    expect(parseGrokLine("not json")).toEqual([]);
    expect(parseGrokLine(turn({ inputTokens: 0, outputTokens: 0 }))).toEqual([]);
    expect(
      parseGrokLine(
        JSON.stringify({ params: { update: { sessionUpdate: "agent_message_chunk" } } }),
      ),
    ).toEqual([]);
  });

  it("looks in GROK_HOME, else ~/.grok, for sessions", () => {
    expect(grokDirectories({ GROK_HOME: "/g" }, "/h")).toEqual([
      expect.stringMatching(/[\\/]g[\\/]sessions$/),
    ]);
    expect(grokDirectories({}, "/h")).toEqual([
      expect.stringMatching(/[\\/]h[\\/]\.grok[\\/]sessions$/),
    ]);
  });
});
