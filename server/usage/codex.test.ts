import { expect, it } from "vitest";
import { mergeActivityCopies } from "./activity.js";
import { dedupeWithinFile } from "./aggregate.js";
import { codexUsageFormat, initialCodexScanState } from "./codex.js";
import { totalTokens } from "./records.js";
import { readLines } from "./transcripts.fixtures.js";

const entry = (type: string, payload: object, time = "05:17:49") => ({
  type,
  timestamp: `2026-08-01T${time}Z`,
  payload,
});
const model = entry("turn_context", { model: "gpt-5.6-sol" });
const tokens = (input: number, output: number, cached = 0, reasoning = 0) => ({
  input_tokens: input,
  cached_input_tokens: cached,
  cache_write_input_tokens: 0,
  output_tokens: output,
  reasoning_output_tokens: reasoning,
  total_tokens: input + output,
});
const counted = (last: object, total?: object, time?: string) => {
  const info = { last_token_usage: last, total_token_usage: total };
  return entry("event_msg", { type: "token_count", info }, time);
};

/** Expects each line of a rollout to count the tokens next to it. */
function expectTokens(lines: readonly (readonly [object, number])[]) {
  const state = initialCodexScanState();
  const read = lines.map(([line]) =>
    readLines(codexUsageFormat, [line], state).records.map(({ totals }) => totalTokens(totals)),
  );
  expect(read).toEqual(lines.map(([, count]) => (count > 0 ? [count] : [])));
  return state;
}

it("counts a request once, for the session and model named before it", () => {
  const request = counted(tokens(19_239, 299, 11_008, 116));
  const session = entry("session_meta", { id: "s1" });
  const { records } = readLines(codexUsageFormat, [request, session, model, request, request]);
  expect(records).toMatchObject([
    {
      provider: "codex",
      model: "gpt-5.6-sol",
      sessionId: "s1",
      totals: { uncachedInputTokens: 8_231, cachedInputTokens: 11_008, reasoningTokens: 116 },
    },
  ]);
});

it("tells a counter that starts again from a repeated line, and one that counts nothing", () => {
  const request = tokens(100, 20);
  const state = expectTokens([
    [model, 0],
    [counted(request, request), 120],
    [counted(request, tokens(200, 40)), 120],
    [counted(request, request), 0],
    [counted(request, request, "05:18:49"), 120],
    [counted(tokens(30, 5), tokens(0, 0), "05:19:00"), 0],
    [counted(request, request, "05:19:01"), 120],
  ]);
  expect(codexUsageFormat.readMalformedRecords?.(state)).toHaveLength(1);
});

it("leaves out the history of its parent that a fork starts with", () => {
  const first = tokens(100, 20);
  expectTokens([
    [entry("session_meta", { id: "child", forked_from_id: "parent" }), 0],
    [entry("session_meta", { id: "parent" }), 0],
    [model, 0],
    [counted(first, first), 0],
    [counted(tokens(50, 10), tokens(150, 30), "05:17:54"), 60],
  ]);
});

it("reads calls of MCP tools and scripts that fail, and forgets a call once it has ended", () => {
  const state = initialCodexScanState();
  const activitiesOf = (type: string, payload: object) =>
    readLines(codexUsageFormat, [entry(type, payload)], state).activities;
  const fetched = activitiesOf("event_msg", {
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
  });
  const call = { type: "custom_tool_call", call_id: "c1", name: "exec", input: "npm test" };
  const started = activitiesOf("response_item", call);
  expect(state.pendingTools).toHaveProperty("c1");
  const text = "Script failed with exit code 1\nAssertionError";
  const ended = activitiesOf("response_item", {
    type: "custom_tool_call_output",
    call_id: "c1",
    output: [{ type: "input_text", text }],
  });
  expect(state.pendingTools).not.toHaveProperty("c1");
  expect(dedupeWithinFile([...fetched, ...started, ...ended], mergeActivityCopies)).toMatchObject([
    {
      provider: "codex",
      kind: "mcp",
      namespace: "github",
      name: "fetch_pr",
      calls: 1,
      errors: 0,
      durationMs: 1250,
    },
    { provider: "codex", kind: "tool", name: "exec", calls: 1, errors: 1 },
  ]);
});
