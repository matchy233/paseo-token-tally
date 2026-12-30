import { describe, expect, it } from "vitest";
import { mergeActivityCopies } from "./activity.js";
import { dedupeWithinFile } from "./aggregate.js";
import { type CodexScanState, codexUsageFormat, initialCodexScanState } from "./codex.js";
import { totalTokens } from "./records.js";
import { readLines } from "./transcripts.fixtures.js";

const parseCodexActivityLine = (line: string, state: CodexScanState) =>
  readLines(codexUsageFormat, [line], state).activities;

function parseCodexLine(line: string, state: CodexScanState) {
  const { records } = readLines(codexUsageFormat, [line], state);
  expect(records.length).toBeLessThanOrEqual(1);
  return records[0] ?? null;
}

const sessionMeta = JSON.stringify({
  type: "session_meta",
  timestamp: "2026-08-01T05:17:41.289Z",
  payload: { type: "session_meta", id: "019fbbc1-b12c-7360-a685-28c181f0025f" },
});
const turnContext = JSON.stringify({
  type: "turn_context",
  timestamp: "2026-08-01T05:17:42.694Z",
  payload: { type: "turn_context", model: "gpt-5.6-sol" },
});
const counters = (input: number, output: number) => ({
  input_tokens: input,
  cached_input_tokens: 0,
  cache_write_input_tokens: 0,
  output_tokens: output,
  reasoning_output_tokens: 0,
  total_tokens: input + output,
});
const counted = (last: unknown, total?: unknown, extra = {}, timestamp = "2026-08-01T05:17:49.919Z") =>
  JSON.stringify({
    type: "event_msg",
    timestamp,
    payload: {
      type: "token_count",
      info: { last_token_usage: last, total_token_usage: total, ...extra },
    },
  });

describe("codex rollout parser", () => {
  it("attributes deltas to preceding turn context and skips duplicate or premature token_count lines", () => {
    const state = initialCodexScanState();
    const request = {
      input_tokens: 19239,
      cached_input_tokens: 11008,
      cache_write_input_tokens: 0,
      output_tokens: 299,
      reasoning_output_tokens: 116,
    };
    expect(parseCodexLine(counted(request), state)).toBeNull();
    parseCodexLine(sessionMeta, state);
    parseCodexLine(turnContext, state);

    const first = parseCodexLine(counted(request), state);
    expect(first).toMatchObject({
      provider: "codex",
      model: "gpt-5.6-sol",
      sessionId: "019fbbc1-b12c-7360-a685-28c181f0025f",
      totals: { uncachedInputTokens: 19239 - 11008, cachedInputTokens: 11008, reasoningTokens: 116 },
    });
    expect(parseCodexLine(counted(request), state)).toBeNull();
  });

  it("handles counter restarts, replays, and malformed zero baselines without double-counting", () => {
    const state = initialCodexScanState();
    parseCodexLine(turnContext, state);
    const req = counters(100, 20);
    const lines = [
      counted(req, req),
      counted(req, counters(200, 40)),
      // Same-timestamp replay ignored
      counted(req, req),
      // Genuine restart at a later timestamp billed
      counted(req, req, {}, "2026-08-01T05:18:49.919Z"),
      // Malformed zero baseline resets sequence and records 1 malformed skip
      counted(counters(30, 5), counters(0, 0), {}, "2026-08-01T05:19:00.000Z"),
      counted(req, req, {}, "2026-08-01T05:19:01.000Z"),
    ];
    const processed = lines.map((line) => {
      const rec = parseCodexLine(line, state);
      return rec === null ? 0 : totalTokens(rec.totals);
    });
    expect(processed).toEqual([120, 120, 0, 120, 0, 120]);
    expect(codexUsageFormat.readMalformedRecords?.(state)).toHaveLength(1);
  });

  it("suppresses copied parent history burst in forked subagent rollouts while billing child turns", () => {
    const forkTs = "2026-08-01T06:00:00.000Z";
    const childMeta = JSON.stringify({
      type: "session_meta",
      timestamp: forkTs,
      payload: {
        type: "session_meta",
        id: "child-1",
        forked_from_id: "parent-1",
      },
    });
    const parentMeta = JSON.stringify({
      type: "session_meta",
      timestamp: forkTs,
      payload: { type: "session_meta", id: "parent-1" },
    });
    const state = initialCodexScanState();
    const lines = [
      childMeta,
      parentMeta,
      JSON.stringify({ type: "turn_context", timestamp: forkTs, payload: { model: "gpt-5.6-sol" } }),
      counted(counters(100, 20), counters(100, 20), {}, forkTs),
      counted(counters(50, 10), counters(150, 30), {}, "2026-08-01T06:00:05.000Z"),
    ];
    const processed = lines.map((line) => {
      const rec = parseCodexLine(line, state);
      return rec === null ? 0 : totalTokens(rec.totals);
    });
    expect(processed).toEqual([0, 0, 0, 0, 60]);
  });

  it("extracts McpToolCall plugins, array-shaped Script failed errors, and clears resolved pendingTools", () => {
    const state = initialCodexScanState();
    const lines = [
      JSON.stringify({
        type: "event_msg",
        timestamp: "2026-04-10T11:01:00Z",
        payload: {
          type: "item_completed",
          item: {
            type: "McpToolCall",
            id: "exec-gh-1",
            server: "github",
            tool: "fetch_pr",
            pluginId: "github@openai-bundled",
            status: "completed",
            duration: { secs: 1, nanos: 250_000_000 },
          },
        },
      }),
      JSON.stringify({
        type: "response_item",
        timestamp: "2026-04-10T11:01:02Z",
        payload: {
          type: "custom_tool_call",
          call_id: "call_arr_1",
          name: "exec",
          input: "npm test",
        },
      }),
      JSON.stringify({
        type: "response_item",
        timestamp: "2026-04-10T11:01:04Z",
        payload: {
          type: "custom_tool_call_output",
          call_id: "call_arr_1",
          output: [{ type: "input_text", text: "Script failed with exit code 1\nAssertionError" }],
        },
      }),
    ];

    const first = parseCodexActivityLine(lines[0]!, state);
    const second = parseCodexActivityLine(lines[1]!, state);
    expect(state.pendingTools?.["call_arr_1"]).toBeDefined();
    const third = parseCodexActivityLine(lines[2]!, state);
    expect(state.pendingTools?.["call_arr_1"]).toBeUndefined();

    expect(dedupeWithinFile([...first, ...second, ...third], mergeActivityCopies)).toEqual([
      expect.objectContaining({
        provider: "codex",
        kind: "mcp",
        namespace: "github",
        name: "fetch_pr",
        calls: 1,
        errors: 0,
        durationMs: 1250,
      }),
      expect.objectContaining({
        provider: "codex",
        kind: "tool",
        name: "exec",
        calls: 1,
        errors: 1,
      }),
    ]);
  });
});
