import * as NodeFS from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { zstdCompressSync } from "node:zlib";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { UsageSummaryInput } from "../../shared/usage.js";
import {
  protoBytes,
  protoNumber,
  protoText,
  seedAntigravityDatabase,
} from "./antigravity.fixtures.js";
import type { FetchApi } from "./cursor.js";
import { createUsageService as createService } from "./service.js";

const sqlite = await import("node:sqlite").catch(() => null);
const started: { flush(): Promise<void> }[] = [];
const createUsageService: typeof createService = (options) => {
  const made = createService(options);
  started.push(made);
  return made;
};
const flushAll = () => Promise.all(started.map((made) => made.flush()));

let root: string;
let home: string;
let dataDir: string;
beforeEach(async () => {
  root = await NodeFS.mkdtemp(NodePath.join(NodeOS.tmpdir(), "usage-service-"));
  home = NodePath.join(root, "home");
  dataDir = NodePath.join(root, "data");
  await NodeFS.mkdir(home, { recursive: true });
});
afterEach(async () => {
  await flushAll();
  started.length = 0;
  await NodeFS.rm(root, { recursive: true, force: true });
});

const rates = {
  "claude-opus-5-5": { input_cost_per_token: 5e-6, output_cost_per_token: 25e-6 },
  "gemini/gemini-4-neon": { input_cost_per_token: 2e-6, output_cost_per_token: 12e-6 },
  "gpt-6.2-sol": {
    input_cost_per_token: 1e-6,
    output_cost_per_token: 10e-6,
    cache_read_input_token_cost: 1e-7,
  },
};

const service = (environment: NodeJS.ProcessEnv = {}, fetchApi?: FetchApi, scanHome = home) =>
  createUsageService({
    home: scanHome,
    environment,
    dataDir,
    fetchJson: async () => rates,
    ...(fetchApi === undefined ? {} : { fetchApi }),
    now: () => Date.parse("2026-11-26T12:00:00Z"),
  });

const input: UsageSummaryInput = {
  since: "2026-11-20T00:00:00+08:00",
  until: "2026-11-27T00:00:00+08:00",
  resolution: "day",
  timeZone: "Asia/Shanghai",
};

async function write(path: string, lines: unknown[]) {
  await NodeFS.mkdir(NodePath.dirname(path), { recursive: true });
  await NodeFS.writeFile(path, lines.map((line) => `${JSON.stringify(line)}\n`).join(""));
}

const claudeTurn = (id: string, timestamp: string, sessionId = "s1", output = 1_000_000) => ({
  type: "assistant",
  timestamp,
  sessionId,
  requestId: `req-${id}`,
  message: { id, model: "claude-opus-5-5", usage: { input_tokens: 0, output_tokens: output } },
});

const codexRollout = (sessionId: string, timestamp: string) => [
  { type: "session_meta", timestamp, payload: { id: sessionId } },
  { type: "turn_context", timestamp, payload: { model: "gpt-6.2-sol" } },
  {
    type: "event_msg",
    timestamp,
    payload: {
      type: "token_count",
      info: {
        last_token_usage: {
          input_tokens: 2_000_000,
          cached_input_tokens: 1_000_000,
          output_tokens: 0,
        },
        total_token_usage: {
          input_tokens: 2_000_000,
          cached_input_tokens: 1_000_000,
          output_tokens: 0,
        },
      },
    },
  },
];

describe("usage access", () => {
  const allowed = {
    codex: true,
    claude: true,
    grok: true,
    cursor: true,
    opencode: true,
    antigravity: true,
    pi: true,
    muse: true,
    copilot: true,
    omp: true,
    kilo: true,
    hermes: true,
    lmstudio: true,
  };
  it("does not scan denied providers and reads nothing before an answer", async () => {
    await write(NodePath.join(home, ".claude", "projects", "p", "a.jsonl"), [
      claudeTurn("m1", "2026-11-20T01:00:00Z"),
    ]);
    await write(
      NodePath.join(home, ".codex", "sessions", "2026", "11", "20", "rollout.jsonl"),
      codexRollout("c1", "2026-11-20T03:00:00Z"),
    );
    const denied = await createUsageService({
      home,
      environment: {},
      dataDir,
      fetchJson: async () => rates,
      now: () => Date.parse("2026-11-26T12:00:00Z"),
      readAccessSettings: async () => ({
        status: "ready",
        values: { answered: true, allowed: { ...allowed, claude: false } },
      }),
    }).readSummary(input);
    expect(denied.buckets.map((bucket) => bucket.provider)).toEqual(["codex"]);
    expect(denied.sources.find((source) => source.provider === "claude")).toMatchObject({
      status: "missing",
      sessions: 0,
    });

    const unanswered = await createUsageService({
      home,
      environment: {},
      dataDir,
      fetchJson: async () => rates,
      now: () => Date.parse("2026-11-26T12:00:00Z"),
      readAccessSettings: async () => ({
        status: "ready",
        values: { answered: false, allowed },
      }),
    }).readSummary(input);
    expect(unanswered.buckets).toEqual([]);
  });

  it("applies the host model filter before aliases and returns the filtered buckets", async () => {
    await write(NodePath.join(home, ".claude", "projects", "p", "a.jsonl"), [
      claudeTurn("m1", "2026-11-20T01:00:00Z"),
    ]);
    await write(
      NodePath.join(home, ".codex", "sessions", "2026", "11", "20", "rollout.jsonl"),
      codexRollout("c1", "2026-11-20T03:00:00Z"),
    );
    const summary = await createUsageService({
      home,
      environment: {},
      dataDir,
      fetchJson: async () => rates,
      now: () => Date.parse("2026-11-26T12:00:00Z"),
      readFilterSettings: async () => ({
        status: "ready",
        values: { exclude: [{ provider: "claude", model: "claude-opus-5-5" }] },
      }),
    }).readSummary(input);
    expect(summary.buckets.map((bucket) => bucket.provider)).toEqual(["codex"]);
  });
});

describe("usage service", () => {
  it("reports every provider missing when no transcript directory exists", async () => {
    const summary = await service().readSummary(input);

    expect(summary.buckets).toEqual([]);
    expect(summary.sources).toEqual([
      expect.objectContaining({ provider: "claude", status: "missing", sessions: 0 }),
      expect.objectContaining({ provider: "codex", status: "missing", sessions: 0 }),
      expect.objectContaining({ provider: "antigravity", status: "missing", sessions: 0 }),
      expect.objectContaining({ provider: "pi", status: "missing", sessions: 0 }),
      expect.objectContaining({ provider: "grok", status: "missing", sessions: 0 }),
      expect.objectContaining({ provider: "muse", status: "missing", sessions: 0 }),
      expect.objectContaining({ provider: "opencode", status: "missing", sessions: 0 }),
      expect.objectContaining({ provider: "cursor", status: "missing", sessions: 0 }),
      expect.objectContaining({ provider: "copilot", status: "missing", sessions: 0 }),
      expect.objectContaining({ provider: "omp", status: "missing", sessions: 0 }),
      expect.objectContaining({ provider: "kilo", status: "missing", sessions: 0 }),
      expect.objectContaining({ provider: "hermes", status: "missing", sessions: 0 }),
      expect.objectContaining({ provider: "lmstudio", status: "missing", sessions: 0 }),
    ]);
    expect(summary.pricing).toMatchObject({ status: "fresh", knownModels: 4 });
    expect(summary).toMatchObject({ resolution: "day", timeZone: "Asia/Shanghai" });
  });

  it("prices Claude and Codex usage into local-day buckets and counts sessions per provider", async () => {
    await write(NodePath.join(home, ".claude", "projects", "p", "a.jsonl"), [
      claudeTurn("m1", "2026-11-20T01:00:00Z"),
      // The same message streamed again in another block counts once.
      claudeTurn("m1", "2026-11-20T01:00:01Z"),
      claudeTurn("m2", "2026-11-21T01:00:00Z", "s2"),
      // Before the window.
      claudeTurn("m0", "2026-11-19T15:59:59Z", "s0"),
    ]);
    // A second, zerosub-managed Claude home holding a copy of m2 and a new session.
    const work = NodePath.join(home, "work");
    await write(NodePath.join(home, ".paseo", "zerosub", "state.json"), [
      { version: 1, accounts: [{ family: "claude", home: work }] },
    ]);
    await write(NodePath.join(work, "projects", "p", "b.jsonl"), [
      claudeTurn("m2", "2026-11-21T01:00:00Z", "s2"),
      claudeTurn("m3", "2026-11-21T02:00:00Z", "s3"),
    ]);
    await write(
      NodePath.join(home, ".codex", "sessions", "2026", "11", "20", "rollout.jsonl"),
      codexRollout("c1", "2026-11-20T03:00:00Z"),
    );

    const summary = await service().readSummary(input);

    expect(
      summary.buckets.map((bucket) => [
        bucket.bucket,
        bucket.provider,
        bucket.records,
        bucket.costUsd,
      ]),
    ).toEqual([
      ["2026-11-20", "claude", 1, 25],
      ["2026-11-20", "codex", 1, expect.closeTo(1.1)],
      ["2026-11-21", "claude", 2, 50],
    ]);
    expect(summary.buckets[1]).toMatchObject({ cacheSavingsUsd: expect.closeTo(0.9) });
    expect(summary.sources).toEqual([
      {
        provider: "claude",
        status: "ok",
        sessions: 3,
        scannedFiles: 2,
        message: null,
        storeId: expect.stringMatching(/^[a-f0-9]{64}$/),
      },
      {
        provider: "codex",
        status: "ok",
        sessions: 1,
        scannedFiles: 1,
        message: null,
        storeId: expect.stringMatching(/^[a-f0-9]{64}$/),
      },
      expect.objectContaining({ provider: "antigravity", status: "missing" }),
      expect.objectContaining({ provider: "pi", status: "missing" }),
      expect.objectContaining({ provider: "grok", status: "missing" }),
      expect.objectContaining({ provider: "muse", status: "missing" }),
      expect.objectContaining({ provider: "opencode", status: "missing" }),
      expect.objectContaining({ provider: "cursor", status: "missing" }),
      expect.objectContaining({ provider: "copilot", status: "missing" }),
      expect.objectContaining({ provider: "omp", status: "missing" }),
      expect.objectContaining({ provider: "kilo", status: "missing" }),
      expect.objectContaining({ provider: "hermes", status: "missing" }),
      expect.objectContaining({ provider: "lmstudio", status: "missing" }),
    ]);
  });

  it("identifies the same Claude store across roots, date ranges, and later-sorting sessions", async () => {
    const otherHome = NodePath.join(root, "other-home");
    const names = Array.from(
      { length: 32 },
      (_, index) => `session-${String(index).padStart(2, "0")}.jsonl`,
    );
    for (const name of names.toReversed()) {
      const file = NodePath.join(home, ".claude", "projects", "first-project", name);
      await write(file, []);
      const old = new Date("2026-08-01T00:00:00Z");
      await NodeFS.utimes(file, old, old);
      await write(NodePath.join(otherHome, ".claude", "projects", "other-project", name), []);
    }
    const id = (await service().readSummary(input)).sources[0]?.storeId;
    expect(id).toMatch(/^[a-f0-9]{64}$/);
    await write(
      NodePath.join(otherHome, ".claude", "projects", "other-project", "session-32.jsonl"),
      [],
    );
    const other = service({}, undefined, otherHome);
    expect(
      (await other.readSummary({ ...input, since: "2026-11-26T00:00:00Z" })).sources[0]?.storeId,
    ).toBe(id);
    await write(
      NodePath.join(otherHome, ".claude", "projects", "other-project", "earliest-sort.jsonl"),
      [],
    );
    expect((await other.readSummary(input)).sources[0]?.storeId).not.toBe(id);
  });

  it("omits the identity for an empty transcript store", async () => {
    await NodeFS.mkdir(NodePath.join(home, ".claude", "projects"), { recursive: true });
    const summary = await service().readSummary(input);
    expect(summary.sources[0]).not.toHaveProperty("storeId");
  });

  it("reads only updates.jsonl of a Grok session, at the cost Grok recorded", async () => {
    const turnLine = (promptId: string) => ({
      params: {
        sessionId: "g1",
        _meta: { agentTimestampMs: Date.parse("2026-11-20T02:00:00Z") },
        update: {
          sessionUpdate: "turn_completed",
          prompt_id: promptId,
          usage: { inputTokens: 100, outputTokens: 10, costUsdTicks: 10_000_000_000 },
        },
      },
    });
    const dir = NodePath.join(home, ".grok", "sessions", "proj", "g1");
    await write(NodePath.join(dir, "updates.jsonl"), [turnLine("p1")]);
    await write(NodePath.join(dir, "chat_history.jsonl"), [turnLine("p2")]);

    const summary = await service().readSummary(input);

    expect(summary.buckets).toEqual([
      expect.objectContaining({ provider: "grok", model: "grok", records: 1, costUsd: 1 }),
    ]);
    expect(summary.sources).toContainEqual(
      expect.objectContaining({
        provider: "grok",
        status: "ok",
        scannedFiles: 1,
        storeId: expect.stringMatching(/^[a-f0-9]{64}$/),
      }),
    );
  });

  it("counts OpenCode's legacy message files, priced by the cost OpenCode recorded", async () => {
    const dir = NodePath.join(home, ".local", "share", "opencode", "storage", "message", "s1");
    await write(NodePath.join(dir, "m1.json"), [
      {
        role: "assistant",
        modelID: "glm-5",
        providerID: "zhipu",
        time: { created: Date.parse("2026-11-20T02:00:00Z") },
        cost: 0.5,
        tokens: { input: 10, output: 5 },
      },
    ]);

    const summary = await service().readSummary(input);

    expect(summary.buckets).toEqual([
      expect.objectContaining({ provider: "opencode", model: "glm-5", records: 1, costUsd: 0.5 }),
    ]);
  });

  it("counts a signed-in Cursor account's billed requests, and fails the source when it is signed out", async () => {
    const token = `h.${Buffer.from(JSON.stringify({ sub: "u1" })).toString("base64url")}.s`;
    const dashboard =
      (status: number): FetchApi =>
      async (url) => {
        const method = url.split("/").pop();
        if (status !== 200) return new Response("{}", { status });
        if (method === "GetTeams") return Response.json({ teams: [] });
        if (method === "GetMe") return Response.json({ userId: 1 });
        return Response.json({
          totalUsageEventsCount: 1,
          usageEventsDisplay: [
            {
              timestamp: String(Date.parse("2026-11-20T02:00:00Z")),
              model: "gpt-5.2-high",
              tokenUsage: { inputTokens: 100, outputTokens: 10, totalCents: 250 },
            },
          ],
        });
      };

    const summary = await service({ CURSOR_TOKEN: token }, dashboard(200)).readSummary(input);
    expect(summary.buckets).toEqual([
      expect.objectContaining({
        provider: "cursor",
        model: "gpt-5.2",
        records: 1,
        costUsd: 2.5,
      }),
    ]);
    expect(summary.sources).toContainEqual(
      expect.objectContaining({ provider: "cursor", status: "ok", sessions: 0 }),
    );

    const refused = await service({ CURSOR_TOKEN: token }, dashboard(401)).readSummary(input);
    expect(refused.buckets).toEqual([]);
    expect(refused.sources).toContainEqual(
      expect.objectContaining({ provider: "cursor", status: "failed" }),
    );
  });

  it("counts Pi sessions by their provider and model, at the cost Pi recorded", async () => {
    await write(NodePath.join(home, ".pi", "agent", "sessions", "--proj--", "s.jsonl"), [
      { type: "session", id: "pi-1", timestamp: "2026-11-20T01:00:00Z" },
      {
        type: "message",
        id: "m1",
        timestamp: "2026-11-20T01:01:00Z",
        message: {
          role: "assistant",
          provider: "deepseek",
          model: "deepseek-v4-pro",
          usage: { input: 1000, output: 100, cost: { total: 0.25 } },
        },
      },
    ]);

    const summary = await service().readSummary(input);

    expect(summary.buckets).toEqual([
      expect.objectContaining({
        bucket: "2026-11-20",
        provider: "pi",
        model: "deepseek-v4-pro",
        records: 1,
        costUsd: 0.25,
      }),
    ]);
    expect(summary.sources).toContainEqual(
      expect.objectContaining({
        provider: "pi",
        status: "ok",
        sessions: 1,
        scannedFiles: 1,
        storeId: expect.stringMatching(/^[a-f0-9]{64}$/),
      }),
    );
  });

  it("counts Copilot CLI events and OMP sessions, with their own provider attribution", async () => {
    await write(NodePath.join(home, ".copilot", "session-state", "cs1", "events.jsonl"), [
      {
        type: "session.start",
        timestamp: "2026-11-20T00:30:00Z",
        data: { sessionId: "cs1", context: { cwd: "/work" } },
      },
      {
        type: "session.usage_record",
        id: "evt-copilot-1",
        timestamp: "2026-11-20T01:00:00Z",
        data: {
          usage: {
            model: "gpt-6-luna",
            inputTokens: 1000,
            outputTokens: 100,
            cacheReadTokens: 200,
            cacheWriteTokens: 300,
            reasoningTokens: 20,
            accounting: { sourceSessionId: "cs1" },
          },
        },
      },
    ]);
    await write(NodePath.join(home, ".omp", "agent", "sessions", "proj", "s.jsonl"), [
      { type: "session", id: "omp-1", timestamp: "2026-11-20T01:00:00Z", cwd: "/work" },
      {
        type: "message",
        id: "m-omp-1",
        timestamp: "2026-11-20T01:01:00Z",
        message: {
          role: "assistant",
          provider: "mistral-vibe",
          model: "deepseek-v4-1-flash-1017",
          usage: {
            input: 1000,
            output: 100,
            reasoningTokens: 20,
            cost: { total: 0.25 },
          },
        },
      },
    ]);

    const summary = await service().readSummary(input);

    expect(summary.buckets).toEqual([
      expect.objectContaining({
        bucket: "2026-11-20",
        provider: "copilot",
        model: "gpt-6-luna",
        records: 1,
      }),
      expect.objectContaining({
        bucket: "2026-11-20",
        provider: "omp",
        model: "deepseek-v4.1-flash",
        records: 1,
        costUsd: 0.25,
      }),
    ]);
    expect(summary.buckets[0]?.totals).toMatchObject({
      uncachedInputTokens: 500,
      cachedInputTokens: 200,
      cacheCreationTokens: 300,
      outputTokens: 100,
      reasoningTokens: 20,
    });
    expect(summary.sources).toContainEqual(
      expect.objectContaining({ provider: "copilot", status: "ok", sessions: 1, scannedFiles: 1 }),
    );
    expect(summary.sources).toContainEqual(
      expect.objectContaining({ provider: "omp", status: "ok", sessions: 1, scannedFiles: 1 }),
    );
  });

  it.skipIf(sqlite === null)(
    "counts Kilo Code's database and Hermes Agent's usage table",
    async () => {
      const { DatabaseSync } = sqlite!;
      const kiloDir = NodePath.join(home, ".local", "share", "kilo");
      await NodeFS.mkdir(kiloDir, { recursive: true });
      const kilo = new DatabaseSync(NodePath.join(kiloDir, "kilo.db"));
      kilo.exec(
        "CREATE TABLE message (id TEXT, session_id TEXT, time_created INTEGER, data TEXT);" +
          "CREATE TABLE session (id TEXT, directory TEXT, parent_id TEXT);",
      );
      kilo.prepare("INSERT INTO session VALUES (?, ?, ?)").run("ks1", "/work", null);
      kilo
        .prepare("INSERT INTO message VALUES (?, ?, ?, ?)")
        .run(
          "km1",
          "ks1",
          Date.parse("2026-11-20T02:00:00Z"),
          JSON.stringify({
            role: "assistant",
            modelID: "glm-5",
            providerID: "kilo",
            time: { created: Date.parse("2026-11-20T02:00:00Z") },
            cost: 0.5,
            tokens: { input: 10, output: 5 },
          }),
        );
      kilo.close();

      const hermesDir = NodePath.join(home, ".hermes");
      await NodeFS.mkdir(hermesDir, { recursive: true });
      const hermes = new DatabaseSync(NodePath.join(hermesDir, "state.db"));
      hermes.exec(`
        CREATE TABLE sessions (id TEXT, cwd TEXT, parent_session_id TEXT);
        CREATE TABLE session_model_usage (
          session_id TEXT, model TEXT, billing_provider TEXT, task TEXT,
          input_tokens INTEGER, output_tokens INTEGER, cache_read_tokens INTEGER,
          cache_write_tokens INTEGER, reasoning_tokens INTEGER,
          estimated_cost_usd REAL, actual_cost_usd REAL, first_seen REAL, last_seen REAL
        );
      `);
      hermes.prepare("INSERT INTO sessions VALUES (?, ?, ?)").run("hs1", "/work", null);
      const seen = Date.parse("2026-11-20T03:00:00Z") / 1000;
      hermes
        .prepare("INSERT INTO session_model_usage VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
        .run(
          "hs1",
          "claude-opus-5-5",
          "anthropic",
          "",
          100,
          20,
          0,
          0,
          5,
          0,
          0.75,
          seen,
          seen,
        );
      hermes.close();

      const summary = await service().readSummary(input);

      expect(summary.buckets).toEqual([
        expect.objectContaining({
          bucket: "2026-11-20",
          provider: "hermes",
          model: "claude-opus-5-5",
          records: 1,
          costUsd: 0.75,
        }),
        expect.objectContaining({
          bucket: "2026-11-20",
          provider: "kilo",
          model: "glm-5",
          records: 1,
          costUsd: 0.5,
        }),
      ]);
      expect(summary.sources).toContainEqual(
        expect.objectContaining({ provider: "kilo", status: "ok", sessions: 1 }),
      );
      expect(summary.sources).toContainEqual(
        expect.objectContaining({ provider: "hermes", status: "ok", sessions: 1 }),
      );
    },
  );

  it("keeps counting a transcript deleted after it was read, across restarts", async () => {
    const file = NodePath.join(home, ".claude", "projects", "p", "a.jsonl");
    await write(file, [claudeTurn("m1", "2026-11-20T01:00:00Z")]);
    await service().readSummary(input);
    await flushAll();
    await NodeFS.rm(file);

    const summary = await service().readSummary(input);
    expect(summary.buckets.map((bucket) => bucket.costUsd)).toEqual([25]);
    expect(summary.sources[0]).not.toHaveProperty("storeId");
  });

  it("reads appended lines on the next call and every line again with refresh", async () => {
    const file = NodePath.join(home, ".claude", "projects", "p", "a.jsonl");
    await write(file, [claudeTurn("m1", "2026-11-20T01:00:00Z")]);
    const usage = service();
    await usage.readSummary(input);
    await NodeFS.appendFile(file, `${JSON.stringify(claudeTurn("m2", "2026-11-20T02:00:00Z"))}\n`);

    expect((await usage.readSummary(input)).buckets[0]?.records).toBe(2);
    expect((await usage.readSummary({ ...input, refresh: true })).buckets[0]?.records).toBe(2);
  });

  it("reads Antigravity conversations and prices effort variants at the base model", async () => {
    const conversations = NodePath.join(home, ".gemini", "antigravity", "conversations");
    await NodeFS.mkdir(conversations, { recursive: true });
    // 2026-11-20T01:00:00Z
    const at = protoBytes(8, protoNumber(1, Date.parse("2026-11-20T01:00:00Z") / 1000));
    seedAntigravityDatabase(NodePath.join(conversations, "conv-1.db"), {
      steps: [
        [
          0,
          [
            ...protoBytes(9, [...protoNumber(2, 1_000_000), ...protoText(11, "r1")]),
            ...at,
            ...protoBytes(24, protoText(12, "Gemini 4 Neon (High)")),
          ],
        ],
      ],
    });

    const summary = await service().readSummary(input);
    expect(summary.buckets).toEqual([
      expect.objectContaining({
        bucket: "2026-11-20",
        provider: "antigravity",
        model: "gemini-4-neon",
        costUsd: 2,
      }),
    ]);
    expect(summary.sources[2]).toEqual({
      provider: "antigravity",
      status: "ok",
      sessions: 1,
      scannedFiles: 1,
      message: null,
      storeId: expect.stringMatching(/^[a-f0-9]{64}$/),
    });
  });

  it("attributes Antigravity conversations via plugin-wrapped Paseo agents, trajectory cwd, and parent chains across restarts", async () => {
    const conversations = NodePath.join(home, ".gemini", "antigravity", "conversations");
    await NodeFS.mkdir(conversations, { recursive: true });
    const repoA = NodePath.join(home, "repo-a");
    const repoB = NodePath.join(home, "repo-b");
    const worktreeB = NodePath.join(home, "wt-b");
    await NodeFS.mkdir(NodePath.join(repoA, ".git"), { recursive: true });
    await NodeFS.writeFile(
      NodePath.join(repoA, ".git", "config"),
      '[remote "origin"]\n\turl = https://github.com/org/repo-a.git\n',
    );
    await NodeFS.mkdir(NodePath.join(repoB, ".git", "worktrees", "wt-b"), { recursive: true });
    await NodeFS.writeFile(
      NodePath.join(repoB, ".git", "config"),
      '[remote "origin"]\n\turl = https://github.com/org/repo-b.git\n',
    );
    await NodeFS.writeFile(
      NodePath.join(repoB, ".git", "worktrees", "wt-b", "commondir"),
      "../..\n",
    );
    await NodeFS.mkdir(worktreeB, { recursive: true });
    await NodeFS.writeFile(
      NodePath.join(worktreeB, ".git"),
      `gitdir: ${NodePath.join(repoB, ".git", "worktrees", "wt-b")}\n`,
    );

    const fileUri = (folder: string) => {
      const normalized = folder.replaceAll("\\", "/");
      return normalized.startsWith("/") ? `file://${normalized}` : `file:///${normalized}`;
    };
    const at = protoBytes(8, protoNumber(1, Date.parse("2026-11-20T01:00:00Z") / 1000));
    const neonStep = (id: string) => [
      ...protoBytes(9, [...protoNumber(2, 1_000_000), ...protoText(11, id)]),
      ...at,
      ...protoBytes(24, protoText(12, "Gemini 4 Neon (High)")),
    ];

    seedAntigravityDatabase(NodePath.join(conversations, "conv-paseo.db"), {
      steps: [[0, neonStep("r-paseo")]],
    });
    seedAntigravityDatabase(NodePath.join(conversations, "conv-child.db"), {
      steps: [[0, neonStep("r-child")]],
      trajectory: [[...protoText(5, "conv-paseo")]],
    });
    seedAntigravityDatabase(NodePath.join(conversations, "conv-standalone.db"), {
      steps: [[0, neonStep("r-standalone")]],
      trajectory: [[...protoBytes(1, protoText(1, fileUri(worktreeB)))]],
    });

    const paseo = {
      agents: {
        list: async () => ({
          entries: [
            {
              agent: {
                id: "ag-1",
                title: "Neon Agent",
                provider: "antigravity",
                cwd: repoA,
                labels: {},
                archivedAt: null,
                persistence: {
                  sessionId: `plugin:${JSON.stringify({ version: 1, data: { sessionId: "conv-paseo" } })}`,
                },
              },
              project: {
                checkout: { mainRepoRoot: repoA },
                workspaceName: "main",
              },
            },
          ],
          pageInfo: { nextCursor: null, hasMore: false },
        }),
      },
    };

    const firstService = service();
    const first = await firstService.readSummary(input, paseo);
    await firstService.flush();

    expect(first.buckets.every((bucket) => bucket.project !== null)).toBe(true);
    expect(Object.keys(first.projects ?? {}).sort()).toEqual([
      "git:github.com/org/repo-a",
      "git:github.com/org/repo-b",
    ]);
    expect(first.agents?.["ag-1"]).toMatchObject({
      project: "git:github.com/org/repo-a",
      sessions: 2,
      childSessions: 1,
    });

    // Delete the worktree and restart the service: cached cwd + project memory must survive.
    await NodeFS.rm(worktreeB, { recursive: true, force: true });
    const second = await service().readSummary(input, paseo);
    expect(second.buckets.every((bucket) => bucket.project !== null)).toBe(true);
    expect(Object.keys(second.projects ?? {}).sort()).toEqual([
      "git:github.com/org/repo-a",
      "git:github.com/org/repo-b",
    ]);
  });

  it("counts a Codex rollout found in both sessions and the archive once", async () => {
    const rollout = codexRollout("c1", "2026-11-20T03:00:00Z");
    await write(
      NodePath.join(home, ".codex", "sessions", "2026", "11", "20", "rollout-c1.jsonl"),
      rollout,
    );
    await write(NodePath.join(home, ".codex", "archived_sessions", "rollout-c1.jsonl"), rollout);

    const summary = await service().readSummary(input);
    expect(summary.buckets.map((bucket) => bucket.records)).toEqual([1]);
    expect(summary.sources[1]).toMatchObject({ status: "ok", sessions: 1, scannedFiles: 2 });
  });

  it("reports skipped malformed Codex counters in the source message", async () => {
    const [meta, context] = codexRollout("c1", "2026-11-20T03:00:00Z");
    await write(NodePath.join(home, ".codex", "sessions", "rollout.jsonl"), [
      meta,
      context,
      {
        type: "event_msg",
        timestamp: "2026-11-20T03:00:01Z",
        payload: { type: "token_count", info: { last_token_usage: { input_tokens: "x" } } },
      },
    ]);

    const summary = await service().readSummary(input);
    expect(summary.sources[1]?.message).toBe(
      "1 malformed or inconsistent usage record was skipped; usage may be incomplete.",
    );
  });

  it("counts LM Studio local server-log responses at zero cost", async () => {
    const log = [
      "[2026-11-20 03:00:00][INFO][local-model] Generated prediction: " +
        JSON.stringify({
          id: "chatcmpl-local",
          created: Date.parse("2026-11-20T03:00:00Z") / 1000,
          model: "qwen4",
          usage: {
            prompt_tokens: 38,
            completion_tokens: 17,
            total_tokens: 55,
            completion_tokens_details: { reasoning_tokens: 12 },
          },
        }),
    ].join("\n");
    await NodeFS.mkdir(NodePath.join(home, ".lmstudio", "server-logs", "2026-11"), {
      recursive: true,
    });
    await NodeFS.writeFile(
      NodePath.join(home, ".lmstudio", "server-logs", "2026-11", "2026-11-20.1.log"),
      log,
    );

    const summary = await service().readSummary(input);
    expect(summary.buckets).toEqual([
      expect.objectContaining({
        bucket: "2026-11-20",
        provider: "lmstudio",
        model: "qwen4",
        costUsd: 0,
        records: 1,
        unpricedRecords: 0,
        totals: {
          uncachedInputTokens: 38,
          cachedInputTokens: 0,
          cacheCreationTokens: 0,
          outputTokens: 17,
          reasoningTokens: 12,
        },
      }),
    ]);
    expect(summary.sources.at(-1)).toMatchObject({ provider: "lmstudio", status: "ok" });
  });

  it("recovers a missing Codex parent history once from the fork that copied the most", async () => {
    const parentId = "parent-missing";
    const tokenCount = (timestamp: string, input: number, cumulative: number) => ({
      type: "event_msg",
      timestamp,
      payload: {
        type: "token_count",
        info: {
          last_token_usage: { input_tokens: input, output_tokens: 0 },
          total_token_usage: { input_tokens: cumulative, output_tokens: 0 },
        },
      },
    });
    const forkRollout = (
      id: string,
      forkTimestamp: string,
      copies: Array<[string, number, number]>,
      real: [string, number, number],
    ) => [
      {
        type: "session_meta",
        timestamp: forkTimestamp,
        payload: { id, forked_from_id: parentId, cwd: "/work/project" },
      },
      { type: "turn_context", timestamp: forkTimestamp, payload: { model: "gpt-6.2-sol" } },
      ...copies.map(([timestamp, input, cumulative]) =>
        tokenCount(timestamp, input, cumulative),
      ),
      tokenCount(...real),
    ];

    const forkA = forkRollout(
      "child-a",
      "2026-11-20T03:00:00.000Z",
      [
        ["2026-11-20T03:00:00.001Z", 1_000_000, 1_000_000],
        ["2026-11-20T03:00:00.002Z", 1_000_000, 2_000_000],
      ],
      ["2026-11-20T03:00:06.000Z", 1_000_000, 3_000_000],
    );
    const forkB = forkRollout(
      "child-b",
      "2026-11-20T04:00:00.000Z",
      [
        ["2026-11-20T04:00:00.001Z", 1_000_000, 1_000_000],
        ["2026-11-20T04:00:00.002Z", 1_000_000, 2_000_000],
        ["2026-11-20T04:00:00.003Z", 2_000_000, 4_000_000],
      ],
      ["2026-11-20T04:00:06.000Z", 1_000_000, 5_000_000],
    );
    await write(NodePath.join(home, ".codex", "sessions", "fork-a.jsonl"), forkA);
    const forkBPath = NodePath.join(home, ".codex", "sessions", "fork-b.jsonl.zst");
    await NodeFS.mkdir(NodePath.dirname(forkBPath), { recursive: true });
    await NodeFS.writeFile(
      forkBPath,
      zstdCompressSync(Buffer.from(forkB.map((line) => `${JSON.stringify(line)}\n`).join(""))),
    );

    const summary = await service().readSummary(input);
    expect(summary.buckets.map((bucket) => [bucket.provider, bucket.model, bucket.records])).toEqual([
      ["codex", "gpt-6.2-sol", 5],
    ]);
    const totals = summary.buckets[0]!.totals;
    expect(
      totals.uncachedInputTokens + totals.cachedInputTokens + totals.cacheCreationTokens +
        totals.outputTokens,
    ).toBe(6_000_000);
    expect(summary.sources[1]).toMatchObject({
      provider: "codex",
      status: "ok",
      sessions: 3,
      message: null,
    });
  });

  it("keeps suppressing Codex fork copies when the parent rollout still exists", async () => {
    const parentId = "parent-present";
    const tokenCount = (timestamp: string, input: number, cumulative: number) => ({
      type: "event_msg",
      timestamp,
      payload: {
        type: "token_count",
        info: {
          last_token_usage: { input_tokens: input, output_tokens: 0 },
          total_token_usage: { input_tokens: cumulative, output_tokens: 0 },
        },
      },
    });
    await write(NodePath.join(home, ".codex", "sessions", "parent.jsonl"), [
      {
        type: "session_meta",
        timestamp: "2026-11-20T02:00:00.000Z",
        payload: { id: parentId, cwd: "/work/project" },
      },
      {
        type: "turn_context",
        timestamp: "2026-11-20T02:00:00.000Z",
        payload: { model: "gpt-6.2-sol" },
      },
      tokenCount("2026-11-20T02:00:01.000Z", 2_000_000, 2_000_000),
    ]);
    await write(NodePath.join(home, ".codex", "sessions", "child.jsonl"), [
      {
        type: "session_meta",
        timestamp: "2026-11-20T03:00:00.000Z",
        payload: { id: "child-present", forked_from_id: parentId, cwd: "/work/project" },
      },
      { type: "turn_context", timestamp: "2026-11-20T03:00:00.000Z", payload: { model: "gpt-6.2-sol" } },
      tokenCount("2026-11-20T03:00:00.001Z", 2_000_000, 2_000_000),
      tokenCount("2026-11-20T03:00:06.000Z", 1_000_000, 3_000_000),
    ]);

    const summary = await service().readSummary(input);
    expect(summary.buckets.map((bucket) => bucket.records)).toEqual([2]);
    const totals = summary.buckets[0]!.totals;
    expect(
      totals.uncachedInputTokens + totals.cachedInputTokens + totals.cacheCreationTokens +
        totals.outputTokens,
    ).toBe(3_000_000);
    expect(summary.sources[1]).toMatchObject({ provider: "codex", sessions: 2 });
  });

  it("rejects a window whose end is not after its start", async () => {
    await expect(service().readSummary({ ...input, until: input.since })).rejects.toThrow(
      "`until`",
    );
  });

  it("re-reads a rewritten file with the same size and mtime only on refresh", async () => {
    const file = NodePath.join(home, ".claude", "projects", "p", "a.jsonl");
    const mtime = new Date("2026-11-20T02:00:00Z");
    await write(file, [claudeTurn("m1", "2026-11-20T01:00:00Z", "s1", 1_000_000)]);
    await NodeFS.utimes(file, mtime, mtime);
    const usage = service();
    await usage.readSummary(input);
    await write(file, [claudeTurn("m1", "2026-11-20T01:00:00Z", "s1", 3_000_000)]);
    await NodeFS.utimes(file, mtime, mtime);

    expect((await usage.readSummary(input)).buckets[0]?.costUsd).toBe(25);
    expect((await usage.readSummary({ ...input, refresh: true })).buckets[0]?.costUsd).toBe(75);
  });

  it("counts a rollout once after Codex compresses it", async () => {
    const plain = NodePath.join(home, ".codex", "sessions", "rollout.jsonl");
    const rollout = codexRollout("c1", "2026-11-20T03:00:00Z");
    await write(plain, rollout);
    const usage = service();
    const before = await usage.readSummary(input);
    const text = rollout
      .map(
        (line) => `${JSON.stringify(line)}
`,
      )
      .join("");
    await NodeFS.writeFile(`${plain}.zst`, zstdCompressSync(Buffer.from(text)));
    await NodeFS.rm(plain);

    const summary = await usage.readSummary(input);
    expect(summary.buckets.map((bucket) => bucket.records)).toEqual([1]);
    expect(summary.sources[1]).toMatchObject({
      scannedFiles: 1,
      storeId: before.sources[1]?.storeId,
    });
  });

  it("forgets saved transcripts older than the retention period", async () => {
    const old = { ...input, since: "2026-08-01T00:00:00Z", until: "2026-08-02T00:00:00Z" };
    const file = NodePath.join(home, ".claude", "projects", "p", "a.jsonl");
    await write(file, [claudeTurn("m1", "2026-08-01T01:00:00Z")]);
    const august = new Date("2026-08-01T02:00:00Z");
    await NodeFS.utimes(file, august, august);
    expect((await service().readSummary(old)).buckets).toHaveLength(1);
    await NodeFS.rm(file);

    expect((await service().readSummary(old)).buckets).toEqual([]);
  });

  it("leaves files and malformed records outside the window out of the source", async () => {
    await write(NodePath.join(home, ".codex", "sessions", "old.jsonl"), [
      ...codexRollout("c0", "2026-11-19T03:00:00Z"),
      {
        type: "event_msg",
        timestamp: "2026-11-19T03:00:01Z",
        payload: { type: "token_count", info: { last_token_usage: { input_tokens: "x" } } },
      },
    ]);

    const summary = await service().readSummary(input);
    expect(summary.sources[1]).toEqual({
      provider: "codex",
      status: "ok",
      sessions: 0,
      scannedFiles: 0,
      message: null,
      storeId: expect.stringMatching(/^[a-f0-9]{64}$/),
    });
  });

  it("keeps repeated equal Codex requests apart while deduping a moved copy", async () => {
    const [meta, context] = codexRollout("c1", "2026-11-20T03:00:00Z");
    const request = (total: number) => ({
      type: "event_msg",
      timestamp: "2026-11-20T03:00:00Z",
      payload: {
        type: "token_count",
        info: {
          last_token_usage: { input_tokens: 1_000_000, output_tokens: 0 },
          total_token_usage: { input_tokens: total, output_tokens: 0 },
        },
      },
    });
    const rollout = [meta, context, request(1_000_000), request(2_000_000)];
    await write(NodePath.join(home, ".codex", "sessions", "rollout.jsonl"), rollout);
    await write(NodePath.join(home, ".codex", "archived_sessions", "rollout.jsonl"), rollout);

    const summary = await service().readSummary(input);
    expect(summary.buckets.map((bucket) => [bucket.records, bucket.costUsd])).toEqual([[2, 2]]);
  });

  it("counts a request at the window start and none at its end", async () => {
    const at = (timestamp: string, id: string) => codexRollout(id, timestamp);
    await write(
      NodePath.join(home, ".codex", "sessions", "start.jsonl"),
      at("2026-11-19T16:00:00Z", "c1"),
    );
    await write(
      NodePath.join(home, ".codex", "sessions", "end.jsonl"),
      at("2026-11-26T16:00:00Z", "c2"),
    );

    const summary = await service().readSummary(input);
    expect(summary.buckets.map((bucket) => [bucket.bucket, bucket.records])).toEqual([
      ["2026-11-20", 1],
    ]);
    expect(summary.sources[1]).toMatchObject({ sessions: 1, scannedFiles: 1 });
  });

  it("re-reads a same-size rewrite whose mtime changed", async () => {
    const file = NodePath.join(home, ".claude", "projects", "p", "a.jsonl");
    await write(file, [claudeTurn("m1", "2026-11-20T01:00:00Z", "s1", 1_000_000)]);
    await NodeFS.utimes(file, new Date("2026-11-20T02:00:00Z"), new Date("2026-11-20T02:00:00Z"));
    const usage = service();
    await usage.readSummary(input);
    await write(file, [claudeTurn("m1", "2026-11-20T01:00:00Z", "s1", 3_000_000)]);
    await NodeFS.utimes(file, new Date("2026-11-20T03:00:00Z"), new Date("2026-11-20T03:00:00Z"));

    expect((await usage.readSummary(input)).buckets[0]?.costUsd).toBe(75);
  });
});
