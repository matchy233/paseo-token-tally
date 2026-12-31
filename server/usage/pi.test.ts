import { expect, it } from "vitest";
import { ompUsageFormat, piUsageFormat } from "./pi.js";
import { readLines, usageRecord } from "./transcripts.fixtures.js";

const at = (minute: number) => `2026-11-27T10:0${minute}:00.000Z`;
const session = { type: "session", id: "s1", timestamp: at(0), cwd: "/work" };
const message = (content: object, id = "m1") => ({
  type: "message",
  id,
  timestamp: at(1),
  message: content,
});
const answer = (usage: object, over: object = {}) =>
  message({
    role: "assistant",
    provider: "deepseek",
    model: "deepseek-v4-pro",
    usage,
    ...over,
  });
const pi = (...lines: unknown[]) => readLines(piUsageFormat, [session, ...lines]);
const omp = (...lines: unknown[]) => readLines(ompUsageFormat, [session, ...lines]);

it.each([
  ["pi", pi, "reasoning"],
  ["omp", omp, "reasoningTokens"],
] as const)("reads an answer in %s with the model it names", (provider, read, reasoning) => {
  const model = "deepseek/deepseek-v4-pro";
  const usage = { input: 100, output: 20, cacheRead: 30, cacheWrite: 4, cost: { total: 0.5 } };
  expect(read(answer({ ...usage, [reasoning]: 5 })).records).toEqual([
    usageRecord([100, 30, 4, 20, 5], {
      provider,
      timestampMs: Date.parse(at(1)),
      model,
      rateModel: "deepseek-v4-pro",
      sessionId: "s1",
      cwd: "/work",
      reportedCostUsd: 0.5,
      dedupeKey: JSON.stringify([provider, "m1", at(1), model]),
    }),
  ]);
});

it("reads the calls OMP makes for itself, and skips turns that failed before they used anything", () => {
  const call = (id: string, usage: object) => ({
    type: "model_usage",
    id,
    timestamp: at(3),
    provider: "anthropic",
    model: "claude-haiku-4-5",
    usage,
  });
  const nothing = { input: 0, output: 0, cost: { total: 0 } };
  const title = call("title", { input: 400, output: 30, cost: { total: 0.0012 } });
  expect(omp(title, call("failed", nothing), answer(nothing)).records).toMatchObject([
    {
      timestampMs: Date.parse(at(3)),
      model: "anthropic/claude-haiku-4-5",
      totals: { uncachedInputTokens: 400, outputTokens: 30 },
      reportedCostUsd: 0.0012,
    },
  ]);
});

it("prices the model that answered, and leaves a cost of zero unreported", () => {
  const usage = { input: 1, output: 1, cost: { total: 0 } };
  expect(pi(answer(usage, { responseModel: "deepseek-v4-flash" })).records).toMatchObject([
    {
      model: "deepseek/deepseek-v4-flash",
      rateModel: "deepseek-v4-flash",
      reportedCostUsd: null,
    },
  ]);
});

it("counts the tokens of tool results and summaries under a name of their own", () => {
  const result = message({ role: "toolResult", usage: { input: 7, output: 0 } });
  const summary = { type: "compaction", id: "c1", timestamp: at(2), usage: { input: 8 } };
  expect(pi(result, summary).records).toMatchObject([
    { model: "Tools/summaries", totals: { uncachedInputTokens: 7 } },
    { model: "Tools/summaries", totals: { uncachedInputTokens: 8 } },
  ]);
});

it("ignores lines of other kinds and a saved state without a session", () => {
  expect(pi("not json", { type: "model_change" }).records).toEqual([]);
  expect(piUsageFormat.isState({ sessionId: "x" })).toBe(true);
  expect(piUsageFormat.isState({})).toBe(false);
});

it("reads a tool call and the error it ended with", () => {
  const { activities } = omp(
    message({
      role: "assistant",
      content: [{ type: "toolCall", id: "tc1", name: "bash", arguments: { command: "pwd" } }],
    }),
    message({
      role: "toolResult",
      toolCallId: "tc1",
      toolName: "bash",
      isError: true,
      content: "exit 1",
    }),
  );
  const bash = {
    provider: "omp",
    sessionId: "s1",
    cwd: "/work",
    kind: "tool",
    name: "bash",
    dedupeKey: "omp:tool:tc1",
  };
  expect(activities).toMatchObject([
    { ...bash, calls: 1, errors: 0 },
    { ...bash, calls: 0, errors: 1 },
  ]);
});
