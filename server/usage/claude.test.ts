// Test shapes ported from T3 Code (MIT, Copyright (c) 2026 T3 Tools Inc.)
import { describe, expect, it } from "vitest";

import { claudeDirectories, parseClaudeLine } from "./claude.js";

function claudeLine(overrides: {
  messageId: string;
  contentType: string;
  model?: string;
  outputTokens?: number;
  speed?: string;
}): string {
  return JSON.stringify({
    type: "assistant",
    timestamp: "2026-08-07T04:05:13.944Z",
    sessionId: "5a128faa-8253-489e-b935-6c08e8e670c0",
    message: {
      id: overrides.messageId,
      role: "assistant",
      model: overrides.model ?? "claude-fable-5",
      content: [{ type: overrides.contentType }],
      usage: {
        input_tokens: 2,
        cache_creation_input_tokens: 66818,
        cache_read_input_tokens: 1000,
        output_tokens: overrides.outputTokens ?? 286,
        ...(overrides.speed === undefined ? {} : { speed: overrides.speed }),
      },
    },
  });
}

describe("parseClaudeLine", () => {
  it("extracts token totals and a dedupe key", () => {
    const [record] = parseClaudeLine(claudeLine({ messageId: "msg_1", contentType: "text" }));

    expect(record).toMatchObject({
      provider: "claude",
      model: "claude-fable-5",
      sessionId: "5a128faa-8253-489e-b935-6c08e8e670c0",
      timestampMs: Date.parse("2026-08-07T04:05:13.944Z"),
      totals: {
        uncachedInputTokens: 2,
        cachedInputTokens: 1000,
        cacheCreationTokens: 66818,
        outputTokens: 286,
        reasoningTokens: 0,
      },
      dedupeKey: "msg_1:",
      speed: "standard",
    });
  });

  it("gives every content block of one message the same dedupe key", () => {
    const [text] = parseClaudeLine(claudeLine({ messageId: "msg_2", contentType: "text" }));
    const [toolUse] = parseClaudeLine(claudeLine({ messageId: "msg_2", contentType: "tool_use" }));

    expect(text?.dedupeKey).toBe(toolUse?.dedupeKey);
  });

  it("reads fast speed", () => {
    const [record] = parseClaudeLine(
      claudeLine({ messageId: "m", contentType: "text", speed: "fast" }),
    );
    expect(record?.speed).toBe("fast");
  });

  it("skips synthetic placeholders, non-assistant lines and broken JSON", () => {
    expect(
      parseClaudeLine(claudeLine({ messageId: "m", contentType: "text", model: "<synthetic>" })),
    ).toEqual([]);
    expect(parseClaudeLine(JSON.stringify({ type: "user", message: { usage: {} } }))).toEqual([]);
    expect(parseClaudeLine("{not json")).toEqual([]);
  });

  it("reports advisor iterations as their own records with 1-hour cache writes", () => {
    const records = parseClaudeLine(
      JSON.stringify({
        type: "assistant",
        timestamp: "2026-10-22T01:31:11.984Z",
        sessionId: "s1",
        requestId: "req_1",
        message: {
          id: "msg_1",
          model: "claude-opus-5-5",
          usage: {
            input_tokens: 4,
            cache_read_input_tokens: 118320,
            cache_creation_input_tokens: 2676,
            output_tokens: 4506,
            iterations: [
              { type: "message", input_tokens: 2, output_tokens: 141 },
              {
                type: "advisor_message",
                model: "claude-fable-5-1",
                input_tokens: 54204,
                cache_creation_input_tokens: 500,
                cache_creation: { ephemeral_5m_input_tokens: 200, ephemeral_1h_input_tokens: 300 },
                output_tokens: 4229,
              },
              { type: "advisor_message", model: "<synthetic>", input_tokens: 5 },
            ],
          },
        },
      }),
    );

    expect(records.map((record) => [record.model, record.dedupeKey])).toEqual([
      ["claude-opus-5-5", "msg_1:req_1"],
      ["claude-fable-5-1", "msg_1:req_1:advisor:1"],
    ]);
    expect(records[1]).toMatchObject({
      sessionId: "s1",
      cacheCreation1hTokens: 300,
      totals: { uncachedInputTokens: 54204, cacheCreationTokens: 500, outputTokens: 4229 },
    });
  });
});

describe("parseClaudeLine edge cases", () => {
  const turn = (
    overrides: Record<string, unknown>,
    usage: Record<string, unknown> = { input_tokens: 1 },
  ) =>
    JSON.stringify({
      type: "assistant",
      timestamp: "2026-08-07T04:05:13.944Z",
      message: { model: "claude-opus-5-5", usage },
      ...overrides,
    });

  it("reads a reported cost and ignores a non-numeric one", () => {
    expect(parseClaudeLine(turn({ costUSD: 0.25 }))[0]?.reportedCostUsd).toBe(0.25);
    expect(parseClaudeLine(turn({ costUSD: "0.25" }))[0]?.reportedCostUsd).toBeNull();
  });

  it("keys by request id alone and leaves an anonymous message unkeyed", () => {
    expect(parseClaudeLine(turn({ requestId: "req_9" }))[0]?.dedupeKey).toBe(":req_9");
    expect(parseClaudeLine(turn({}))[0]?.dedupeKey).toBeNull();
    expect(parseClaudeLine(turn({}))[0]?.sessionId).toBe("");
  });

  it("omits 1-hour cache writes when the split reports none", () => {
    const [record] = parseClaudeLine(
      turn({}, { cache_creation: { ephemeral_1h_input_tokens: 0 } }),
    );
    expect(record).not.toHaveProperty("cacheCreation1hTokens");
  });

  it("skips lines without an assistant message, usage or valid timestamp", () => {
    for (const line of [
      "null",
      "[]",
      JSON.stringify({ type: "assistant" }),
      JSON.stringify({ type: "assistant", message: null }),
      JSON.stringify({ type: "assistant", message: { model: "claude-opus-5-5" } }),
      JSON.stringify({ type: "user", message: { model: "claude-opus-5-5", usage: {} } }),
      turn({ timestamp: "not a time" }),
      turn({ message: { usage: { input_tokens: 1 } } }),
    ]) {
      expect(parseClaudeLine(line), line).toEqual([]);
    }
  });

  it("skips advisor iterations that are not objects or not advisor messages", () => {
    const records = parseClaudeLine(
      turn({
        message: {
          model: "claude-opus-5-5",
          usage: { iterations: [null, { type: "message", model: "x" }] },
        },
      }),
    );
    expect(records).toHaveLength(1);
  });
});

describe("claudeDirectories", () => {
  it("lists CLAUDE_CONFIG_DIR, ~/.claude and every ~/.claude.<name> home directory once", () => {
    const dirs = claudeDirectories({ CLAUDE_CONFIG_DIR: "/h/.claude.work" }, "/h", [
      ".claude",
      ".claude.work",
      ".claude.work",
      ".claude.",
      ".codex",
    ]);
    expect(dirs.map((dir) => dir.replaceAll("\\", "/"))).toEqual([
      "/h/.claude.work/projects",
      "/h/.claude/projects",
      "/h/.claude.work/projects",
    ]);
  });
});
