import * as NodeFS from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { lmstudioDirectory, parseLmStudioLog, readLmStudioUsage } from "./lmstudio.js";

const prediction = (over: Record<string, unknown> = {}) =>
  [
    "[2026-12-14 00:16:51][INFO][qwen4] Model generated tool calls: []",
    `[2026-12-14 00:16:51][INFO][qwen4] Generated prediction: ${JSON.stringify(
      {
        id: "chatcmpl-test-1",
        object: "chat.completion",
        created: Date.parse("2026-12-14T08:16:51Z") / 1000,
        model: "qwen4",
        choices: [
          {
            index: 0,
            message: {
              role: "assistant",
              content: 'A brace in a string: } { "not": "json" }',
            },
          },
        ],
        usage: {
          prompt_tokens: 38,
          completion_tokens: 17,
          total_tokens: 55,
          completion_tokens_details: { reasoning_tokens: 12 },
        },
        ...over,
      },
      null,
      2,
    )}`,
  ].join("\n");

describe("LM Studio local server logs", () => {
  it("reads one usage record per generated prediction", () => {
    const log = `${prediction()}\n[2026-12-14 00:16:52][DEBUG] something else\n`;
    expect(parseLmStudioLog(log)).toEqual([
      {
        provider: "lmstudio",
        timestampMs: Date.parse("2026-12-14T08:16:51Z"),
        model: "qwen4",
        sessionId: "",
        totals: {
          uncachedInputTokens: 38,
          cachedInputTokens: 0,
          cacheCreationTokens: 0,
          outputTokens: 17,
          reasoningTokens: 12,
        },
        reportedCostUsd: 0,
        speed: "standard",
        dedupeKey: "lmstudio:chatcmpl-test-1",
      },
    ]);
  });

  it("skips malformed/zero records, clamps reasoning, and falls back to the log model and local time", () => {
    const noCreated = prediction({
      created: undefined,
      id: undefined,
      model: " ",
      usage: {
        prompt_tokens: 10,
        completion_tokens: 3,
        completion_tokens_details: { reasoning_tokens: 99 },
      },
    }).replaceAll("[INFO][qwen4]", "[INFO][local-model]");
    const zero = prediction({
      id: "chatcmpl-zero",
      usage: { prompt_tokens: 0, completion_tokens: 0 },
    });
    const broken = "[2026-12-14 00:16:51][INFO][qwen4] Generated prediction: { not json }";
    const records = parseLmStudioLog(`${noCreated}\n${zero}\n${broken}\n`);
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({
      model: "local-model",
      timestampMs: new Date(2026, 11, 14, 0, 16, 51).getTime(),
      totals: { uncachedInputTokens: 10, outputTokens: 3, reasoningTokens: 3 },
      dedupeKey: null,
    });
  });

  it("filters by timestamp and reads nested month logs", async () => {
    const old = Date.parse("2026-12-04T08:00:00Z");
    const log = `${prediction({ created: old / 1000 })}\n${prediction({
      id: "chatcmpl-new",
      created: Date.parse("2026-12-14T08:16:51Z") / 1000,
    })}\n`;
    expect(parseLmStudioLog(log, Date.parse("2026-12-10T00:00:00Z"))).toHaveLength(1);
    expect(parseLmStudioLog(log, Date.parse("2026-12-14T08:16:52Z"))).toEqual([]);
  });
});

describe("readLmStudioUsage", () => {
  let root: string;
  let home: string;
  beforeEach(async () => {
    root = await NodeFS.mkdtemp(NodePath.join(NodeOS.tmpdir(), "lmstudio-usage-"));
    home = NodePath.join(root, "home");
    await NodeFS.mkdir(home, { recursive: true });
  });
  afterEach(async () => {
    await NodeFS.rm(root, { recursive: true, force: true });
  });

  it("reads logs under ~/.lmstudio/server-logs and reports a missing directory", async () => {
    expect(await readLmStudioUsage({}, home, 0)).toMatchObject({ missing: true, files: [] });
    const dir = NodePath.join(lmstudioDirectory({}, home), "2026-12");
    await NodeFS.mkdir(dir, { recursive: true });
    const file = NodePath.join(dir, "2026-12-14.1.log");
    await NodeFS.writeFile(file, prediction());
    const read = await readLmStudioUsage({}, home, 0);
    expect(read).toMatchObject({ missing: false, error: false });
    expect(read.files).toHaveLength(1);
    expect(read.files[0]?.path).toBe(file);
    expect(read.files[0]?.records).toHaveLength(1);
  });

  it("uses LMSTUDIO_HOME and skips logs older than the window", async () => {
    const custom = NodePath.join(root, "custom-home");
    const dir = NodePath.join(lmstudioDirectory({ LMSTUDIO_HOME: custom }, home), "2026-12");
    await NodeFS.mkdir(dir, { recursive: true });
    const file = NodePath.join(dir, "old.log");
    await NodeFS.writeFile(file, prediction());
    const old = new Date("2026-12-01T00:00:00Z");
    await NodeFS.utimes(file, old, old);
    expect(
      await readLmStudioUsage({ LMSTUDIO_HOME: custom }, home, Date.parse("2026-12-10T00:00:00Z")),
    ).toMatchObject({ missing: false, files: [] });
    expect(lmstudioDirectory({}, "/home/u")).toMatch(/[\\/]home[\\/]u[\\/]\.lmstudio[\\/]server-logs$/);
  });
});
