import { describe, expect, it } from "vitest";
import {
  ompDirectories,
  ompUsageFormat,
  parseOmpLines,
  parsePiLines,
  piDirectories,
  piUsageFormat,
} from "./pi.js";

const session = JSON.stringify({
  type: "session",
  id: "s1",
  timestamp: "2026-11-27T10:00:00.000Z",
});
const assistant = (usage: object, extra: object = {}) =>
  JSON.stringify({
    type: "message",
    id: "m1",
    timestamp: "2026-11-27T10:01:00.000Z",
    message: {
      role: "assistant",
      provider: "deepseek",
      model: "deepseek-v4-pro",
      usage,
      ...extra,
    },
  });

describe("Pi usage", () => {
  it("reads an assistant message as one record of its provider and model", () => {
    const records = parsePiLines([
      session,
      assistant({
        input: 100,
        output: 20,
        cacheRead: 30,
        cacheWrite: 4,
        reasoning: 5,
        cost: { total: 0.5 },
      }),
    ]);
    expect(records).toEqual([
      {
        provider: "pi",
        timestampMs: Date.parse("2026-11-27T10:01:00.000Z"),
        model: "deepseek/deepseek-v4-pro",
        rateModel: "deepseek-v4-pro",
        sessionId: "s1",
        totals: {
          uncachedInputTokens: 100,
          cachedInputTokens: 30,
          cacheCreationTokens: 4,
          outputTokens: 20,
          reasoningTokens: 5,
        },
        reportedCostUsd: 0.5,
        speed: "standard",
        dedupeKey: JSON.stringify([
          "pi",
          "m1",
          "2026-11-27T10:01:00.000Z",
          "deepseek/deepseek-v4-pro",
        ]),
      },
    ]);
  });

  it("skips failed turns that used no tokens and cost nothing", () => {
    expect(parsePiLines([session, assistant({ input: 0, output: 0, cost: { total: 0 } })])).toEqual(
      [],
    );
  });

  it("prices by the response model when Pi reports one, and leaves a zero cost unreported", () => {
    const [record] = parsePiLines([
      session,
      assistant(
        { input: 1, output: 1, cost: { total: 0 } },
        { responseModel: "deepseek-v4-flash" },
      ),
    ]);
    expect(record).toMatchObject({
      model: "deepseek/deepseek-v4-flash",
      rateModel: "deepseek-v4-flash",
      reportedCostUsd: null,
    });
  });

  it("files tool results and summaries under Tools/summaries", () => {
    const toolResult = JSON.stringify({
      type: "message",
      id: "m2",
      timestamp: "2026-11-27T10:02:00.000Z",
      message: { role: "toolResult", usage: { input: 7, output: 0 } },
    });
    expect(parsePiLines([session, toolResult])).toMatchObject([
      { model: "Tools/summaries", totals: { uncachedInputTokens: 7 } },
    ]);
  });

  it("ignores lines that are not Pi usage entries", () => {
    expect(parsePiLines([session, "not json", JSON.stringify({ type: "model_change" })])).toEqual(
      [],
    );
  });

  it("rejects a saved state without a session id", () => {
    expect(piUsageFormat.state?.isValid({ sessionId: "x" })).toBe(true);
    expect(piUsageFormat.state?.isValid({})).toBe(false);
  });

  it("looks in PI_CODING_AGENT_SESSION_DIR, then PI_CODING_AGENT_DIR, then ~/.pi/agent", () => {
    expect(piDirectories({ PI_CODING_AGENT_SESSION_DIR: "/s" }, "/home/u")).toEqual([
      expect.stringMatching(/[\\/]s$/),
    ]);
    expect(piDirectories({ PI_CODING_AGENT_DIR: "/a" }, "/home/u")).toEqual([
      expect.stringMatching(/[\\/]a[\\/]sessions$/),
    ]);
    expect(piDirectories({}, "/home/u")).toEqual([
      expect.stringMatching(/[\\/]home[\\/]u[\\/]\.pi[\\/]agent[\\/]sessions$/),
    ]);
  });
});

describe("OMP usage", () => {
  it("reads OMP messages with Pi's format and its reasoningTokens field", () => {
    const records = parseOmpLines([
      session,
      assistant(
        {
          input: 15680,
          output: 244,
          cacheRead: 0,
          cacheWrite: 0,
          reasoningTokens: 138,
          cost: { total: 0.005 },
        },
        { provider: "mistral-vibe", model: "deepseek-v4-1-flash-1017" },
      ),
    ]);
    expect(records).toEqual([
      {
        provider: "omp",
        timestampMs: Date.parse("2026-11-27T10:01:00.000Z"),
        model: "mistral-vibe/deepseek-v4-1-flash-1017",
        rateModel: "deepseek-v4-1-flash-1017",
        sessionId: "s1",
        totals: {
          uncachedInputTokens: 15680,
          cachedInputTokens: 0,
          cacheCreationTokens: 0,
          outputTokens: 244,
          reasoningTokens: 138,
        },
        reportedCostUsd: 0.005,
        speed: "standard",
        dedupeKey: JSON.stringify([
          "omp",
          "m1",
          "2026-11-27T10:01:00.000Z",
          "mistral-vibe/deepseek-v4-1-flash-1017",
        ]),
      },
    ]);
  });

  it("reads OMP model_usage auxiliary entries and skips empty ones", () => {
    const auxiliary = JSON.stringify({
      type: "model_usage",
      id: "mu1",
      parentId: "m1",
      timestamp: "2026-11-27T10:03:00.000Z",
      purpose: "title",
      role: "smol",
      api: "anthropic-messages",
      provider: "anthropic",
      model: "claude-haiku-4-5",
      usage: {
        input: 400,
        output: 30,
        cacheRead: 120,
        cacheWrite: 10,
        reasoningTokens: 5,
        cost: { total: 0.0012 },
      },
      stopReason: "stop",
    });
    const empty = JSON.stringify({
      type: "model_usage",
      id: "mu2",
      parentId: "m1",
      timestamp: "2026-11-27T10:04:00.000Z",
      purpose: "title",
      api: "anthropic-messages",
      provider: "anthropic",
      model: "claude-haiku-4-5",
      usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: { total: 0 } },
      stopReason: "error",
    });

    expect(parseOmpLines([session, auxiliary, empty])).toEqual([
      {
        provider: "omp",
        timestampMs: Date.parse("2026-11-27T10:03:00.000Z"),
        model: "anthropic/claude-haiku-4-5",
        rateModel: "claude-haiku-4-5",
        sessionId: "s1",
        totals: {
          uncachedInputTokens: 400,
          cachedInputTokens: 120,
          cacheCreationTokens: 10,
          outputTokens: 30,
          reasoningTokens: 5,
        },
        reportedCostUsd: 0.0012,
        speed: "standard",
        dedupeKey: JSON.stringify([
          "omp",
          "mu1",
          "2026-11-27T10:03:00.000Z",
          "anthropic/claude-haiku-4-5",
        ]),
      },
    ]);
  });

  it("extracts OMP tool call and error activity records", () => {
    const state = ompUsageFormat.state!.initial();
    const lines = [
      JSON.stringify({
        type: "session",
        id: "omp-s2",
        timestamp: "2026-11-27T10:00:00.000Z",
        cwd: "/work/omp",
      }),
      JSON.stringify({
        type: "message",
        id: "m-call",
        timestamp: "2026-11-27T10:01:00.000Z",
        message: {
          role: "assistant",
          content: [{ type: "toolCall", id: "tc1", name: "bash", arguments: { command: "pwd" } }],
        },
      }),
      JSON.stringify({
        type: "message",
        id: "m-res",
        timestamp: "2026-11-27T10:01:02.000Z",
        message: {
          role: "toolResult",
          toolCallId: "tc1",
          toolName: "bash",
          isError: true,
          content: "exit 1",
        },
      }),
    ];
    ompUsageFormat.parseLine(lines[0]!, state);
    const activities = lines.flatMap((line) => ompUsageFormat.parseActivityLine?.(line, state) ?? []);
    expect(activities).toMatchObject([
      {
        provider: "omp",
        sessionId: "omp-s2",
        cwd: "/work/omp",
        kind: "tool",
        name: "bash",
        calls: 1,
        errors: 0,
        dedupeKey: "omp:tool:tc1",
      },
      {
        provider: "omp",
        sessionId: "omp-s2",
        cwd: "/work/omp",
        kind: "tool",
        name: "bash",
        calls: 0,
        errors: 1,
        dedupeKey: "omp:tool:tc1",
      },
    ]);
  });

  it("looks in OMP's agent sessions directory", () => {
    expect(ompDirectories({ OMP_CODING_AGENT_SESSION_DIR: "/s" }, "/home/u")).toEqual([
      expect.stringMatching(/[\\/]s$/),
    ]);
    expect(ompDirectories({ OMP_CODING_AGENT_DIR: "/a" }, "/home/u")).toEqual([
      expect.stringMatching(/[\\/]a[\\/]sessions$/),
    ]);
    expect(ompDirectories({}, "/home/u")).toEqual([
      expect.stringMatching(/[\\/]home[\\/]u[\\/]\.omp[\\/]agent[\\/]sessions$/),
    ]);
  });
});
