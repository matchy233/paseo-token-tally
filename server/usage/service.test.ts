import { existsSync, readFileSync, statSync } from "node:fs";
import * as NodeFS from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { DatabaseSync } from "node:sqlite";
import { zstdCompressSync } from "node:zlib";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { UsageSummaryInput } from "../../shared/contracts/usage.js";
import { loadAgentDirectory, type AgentDirectoryClient } from "../agentDirectory.js";
import { ActivityAggregator, estimatePayloadTokens } from "./activity.js";
import { createAntigravityReader } from "./antigravity.js";
import { listAntigravityActivityFiles } from "./antigravityActivity.js";
import {
  protoBytes,
  protoNumber,
  protoText,
  seedAntigravityDatabase,
} from "./antigravity.fixtures.js";
import { CacheFile, sameEntries } from "./cacheFile.js";
import { claudeUsageFormat } from "./claude.js";
import { readCursorUsage, type FetchApi } from "./cursor.js";
import { museUsageFormat } from "./muse.js";
import { readOpenCodeUsage } from "./opencode.js";
import { createProjectFinder, type ProjectFileSystem } from "./projectRoots.js";
import { createProjectResolver, paseoWorktreeId } from "./projectResolver.js";
import { createRatesLoader, writeFileAtomically } from "./rates.js";
import {
  type CachedFile,
  decodeScanCache,
  encodeScanCache,
  PREVIOUS_SCAN_CACHE_FILE_NAME,
  SCAN_CACHE_FILE_NAME,
  type ScanState,
} from "./scanCache.js";
import { createCursorScanner } from "./sources.js";
import { scanTranscriptDir } from "./transcriptScan.js";
import { createUsageService as createService } from "./service.js";
import { listTranscriptFiles } from "./transcripts.js";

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
  message: {
    id,
    model: "claude-opus-5-5",
    usage: { input_tokens: 0, output_tokens: output },
    content: [{ type: "tool_use", id: `tool-${id}`, name: "Bash", input: { command: "ls" } }],
  },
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

describe("usage service end-to-end", () => {
  it("aggregates Claude (incl. zerosub home), Codex, and activity buckets while rejecting invalid windows", async () => {
    await expect(service().readSummary({ ...input, until: input.since })).rejects.toThrow("`until`");

    await write(NodePath.join(home, ".claude", "projects", "p", "a.jsonl"), [
      claudeTurn("m1", "2026-11-20T01:00:00Z"),
      claudeTurn("m1", "2026-11-20T01:00:01Z"),
      claudeTurn("m2", "2026-11-21T01:00:00Z", "s2"),
    ]);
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
    expect(summary.buckets.map((b) => [b.bucket, b.provider, b.records, b.costUsd])).toEqual([
      ["2026-11-20", "claude", 1, 25],
      ["2026-11-20", "codex", 1, expect.closeTo(1.1)],
      ["2026-11-21", "claude", 2, 50],
    ]);
    expect(summary.buckets[1]).toMatchObject({ cacheSavingsUsd: expect.closeTo(0.9) });
    expect(summary.activityBuckets?.some((b) => b.provider === "claude" && b.name === "Bash")).toBe(
      true,
    );
    expect(summary.sources.find((s) => s.provider === "claude")).toMatchObject({
      status: "ok",
      sessions: 3,
    });
    expect(summary.sessionPresence).toBeUndefined();
  });

  it("counts the sessions of Managed, Custom and ZeroSub accounts once, keeping the default ones", async () => {
    const custom = NodePath.join(home, "claude-work");
    const managed = NodePath.join(home, "managed", "codex-work");
    const zerosub = NodePath.join(home, "codex-zerosub");
    const rollout = (dir: string, id: string, folder = "sessions") =>
      write(
        NodePath.join(dir, folder, `rollout-${id}.jsonl`),
        codexRollout(id, "2026-11-20T03:00:00Z"),
      );
    await write(NodePath.join(home, ".claude", "projects", "p", "a.jsonl"), [
      claudeTurn("m1", "2026-11-20T01:00:00Z"),
    ]);
    await rollout(NodePath.join(home, ".codex"), "c1");
    await write(NodePath.join(custom, "projects", "p", "b.jsonl"), [
      claudeTurn("m2", "2026-11-21T01:00:00Z", "s2"),
    ]);
    await rollout(managed, "c2");
    await rollout(managed, "c3", "archived_sessions");
    await rollout(zerosub, "c1");
    await rollout(zerosub, "c4");
    await write(NodePath.join(home, ".paseo", "zerosub", "state.json"), [
      { version: 1, accounts: [{ family: "codex", home: zerosub, auth: "api" }] },
    ]);
    const providers = {
      "claude-work": {
        extends: "claude",
        instanceSettings: { configDir: { mode: "custom", path: custom } },
      },
      "codex-work": { extends: "codex", instanceSettings: { codexHome: { mode: "managed" } } },
    };
    const paseo = {
      agents: {
        list: async () => ({ entries: [], pageInfo: { nextCursor: null, hasMore: false } }),
      },
      config: { get: async () => ({ config: { providers } }) },
      providers: {
        snapshot: async () => ({
          entries: [{ provider: "codex-work", instanceSettings: { managedDirPath: managed } }],
        }),
      },
    };

    const summary = await service().readSummary(input, paseo);

    expect(summary.sources.find((s) => s.provider === "claude")).toMatchObject({ sessions: 2 });
    expect(summary.sources.find((s) => s.provider === "codex")).toMatchObject({ sessions: 4 });
    expect(summary.buckets.map((b) => [b.bucket, b.provider, b.records, b.costUsd])).toEqual([
      ["2026-11-20", "claude", 1, 25],
      ["2026-11-20", "codex", 4, expect.closeTo(4.4)],
      ["2026-11-21", "claude", 1, 25],
    ]);
    expect(
      summary.activityBuckets?.some((b) => b.bucket === "2026-11-21" && b.name === "Bash"),
    ).toBe(true);
  });

  it("names Paseo agents from the saved directory when a reader has no Paseo client", async () => {
    await write(NodePath.join(home, ".claude", "projects", "p", "a.jsonl"), [
      claudeTurn("m1", "2026-11-20T01:00:00Z", "sess-agent"),
      claudeTurn("m2", "2026-11-20T02:00:00Z", "sess-plain"),
    ]);
    const agentDirectoryFile = NodePath.join(dataDir, "agent-directory.json");
    const paseo = {
      agents: {
        list: async () => ({
          entries: [
            {
              agent: {
                id: "ag-1",
                title: "Fix the widget",
                provider: "claude",
                cwd: home,
                labels: {},
                archivedAt: null,
                persistence: { sessionId: "sess-agent" },
              },
              project: null,
            },
          ],
          pageInfo: { nextCursor: null, hasMore: false },
        }),
      },
    };
    const withFile = () =>
      createUsageService({
        home,
        environment: {},
        dataDir,
        fetchJson: async () => rates,
        now: () => Date.parse("2026-11-26T12:00:00Z"),
        agentDirectoryFile,
      });

    const plugin = withFile();
    await plugin.readSummary(input, paseo);
    await plugin.flush();
    const standalone = await withFile().readSummary(input);

    expect(standalone.agents?.["ag-1"]).toMatchObject({ title: "Fix the widget", sessions: 1 });
    expect(standalone.outsideSessions).toBe(1);
    expect((await service().readSummary(input)).agents).toEqual({});
  });

  it("does not let an agent whose projectRoot is home swallow unrelated subdirectories", async () => {
    const projectDir = NodePath.join(home, "my-app");
    const parentDir = NodePath.join(home, "parent-proj");
    const nestedDir = NodePath.join(parentDir, "sub");
    await NodeFS.mkdir(projectDir, { recursive: true });
    await NodeFS.mkdir(nestedDir, { recursive: true });
    await write(NodePath.join(home, ".claude", "projects", "p", "a.jsonl"), [
      { ...claudeTurn("m1", "2026-11-20T01:00:00Z", "sess-home-agent"), cwd: home },
      { ...claudeTurn("m2", "2026-11-20T02:00:00Z", "sess-my-app"), cwd: projectDir },
      { ...claudeTurn("m3", "2026-11-20T02:30:00Z", "sess-parent-agent"), cwd: parentDir },
      { ...claudeTurn("m4", "2026-11-20T02:45:00Z", "sess-nested"), cwd: nestedDir },
    ]);
    const agentDirectoryFile = NodePath.join(dataDir, "agent-directory.json");
    const paseo = {
      agents: {
        list: async () => ({
          entries: [
            {
              agent: {
                id: "ag-home",
                title: "Home scratch",
                provider: "pi",
                cwd: home,
                labels: {},
                archivedAt: "2026-11-20T03:00:00Z",
                persistence: { sessionId: "sess-home-agent" },
              },
              project: null,
            },
            {
              agent: {
                id: "ag-parent",
                title: "Parent work",
                provider: "claude",
                cwd: parentDir,
                labels: {},
                archivedAt: null,
                persistence: { sessionId: "sess-parent-agent" },
              },
              project: null,
            },
          ],
          pageInfo: { nextCursor: null, hasMore: false },
        }),
      },
    };
    const plugin = createUsageService({
      home,
      environment: {},
      dataDir,
      fetchJson: async () => rates,
      now: () => Date.parse("2026-11-26T12:00:00Z"),
      agentDirectoryFile,
    });
    const summary = await plugin.readSummary(input, paseo);

    expect(summary.projects?.["dir:my-app"]).toMatchObject({ name: "my-app", sessions: 1 });
    expect(summary.projects?.["dir:parent-proj"]).toMatchObject({ name: "parent-proj", sessions: 2 });
    expect(summary.buckets.some((b) => b.project === "dir:my-app")).toBe(true);
    expect(summary.buckets.some((b) => b.agent === "ag-home" && b.project === null)).toBe(true);
  });

  it("leaves project totals alone for a saved entry without a project root", async () => {
    const parentDir = NodePath.join(home, "parent-proj");
    const nestedDir = NodePath.join(parentDir, "sub");
    await NodeFS.mkdir(nestedDir, { recursive: true });
    await write(NodePath.join(home, ".claude", "projects", "p", "a.jsonl"), [
      { ...claudeTurn("m1", "2026-11-20T01:00:00Z", "sess-entry"), cwd: parentDir },
      { ...claudeTurn("m2", "2026-11-20T02:00:00Z", "sess-nested"), cwd: nestedDir },
    ]);
    const agentDirectoryFile = NodePath.join(dataDir, "agent-directory.json");
    await NodeFS.mkdir(dataDir, { recursive: true });
    await NodeFS.writeFile(
      agentDirectoryFile,
      JSON.stringify({
        version: 1,
        entries: [
          ["sess-entry", { id: "cli", title: "Terminal", provider: "claude", cwd: parentDir, projectRoot: null }],
        ],
      }),
    );
    const summary = await createUsageService({
      home,
      environment: {},
      dataDir,
      fetchJson: async () => rates,
      now: () => Date.parse("2026-11-26T12:00:00Z"),
      agentDirectoryFile,
    }).readSummary(input);

    expect(summary.agents?.["cli"]).toMatchObject({ project: "dir:parent-proj", sessions: 1 });
    expect(summary.projects).toMatchObject({
      "dir:parent-proj": { sessions: 1 },
      "dir:sub": { sessions: 1 },
    });
  });

  it("keeps a child session in its parent's project when a saved entry names the child", async () => {
    const parentDir = NodePath.join(home, "parent-proj");
    const childDir = NodePath.join(home, "elsewhere");
    await NodeFS.mkdir(parentDir, { recursive: true });
    await NodeFS.mkdir(childDir, { recursive: true });
    const day = NodePath.join(home, ".codex", "sessions", "2026", "11", "20");
    await write(NodePath.join(day, "parent.jsonl"), codexRollout("parent", "2026-11-20T01:00:00Z"));
    const [, ...turns] = codexRollout("child", "2026-11-20T02:01:00Z");
    await write(NodePath.join(day, "child.jsonl"), [
      {
        type: "session_meta",
        timestamp: "2026-11-20T02:00:00Z",
        payload: { id: "child", forked_from_id: "parent", cwd: childDir },
      },
      ...turns,
    ]);
    const agentDirectoryFile = NodePath.join(dataDir, "agent-directory.json");
    await NodeFS.mkdir(dataDir, { recursive: true });
    const saved = { title: null, provider: "codex", cwd: parentDir };
    await NodeFS.writeFile(
      agentDirectoryFile,
      JSON.stringify({
        version: 1,
        entries: [
          ["parent", { ...saved, id: "agent", projectRoot: parentDir }],
          ["child", { ...saved, id: "cli", projectRoot: null }],
        ],
      }),
    );
    const summary = await createUsageService({
      home,
      environment: {},
      dataDir,
      fetchJson: async () => rates,
      now: () => Date.parse("2026-11-26T12:00:00Z"),
      agentDirectoryFile,
    }).readSummary(input);

    expect(summary.agents?.["cli"]).toMatchObject({ project: "dir:parent-proj", childSessions: 0 });
    expect(summary.projects).toMatchObject({ "dir:parent-proj": { sessions: 2 } });
  });

  it("never treats home as a project even when home has .git or different path casing", async () => {
    const projectDir = NodePath.join(home, "my-app");
    const homeGitDir = NodePath.join(home, ".git");
    await NodeFS.mkdir(projectDir, { recursive: true });
    await NodeFS.mkdir(homeGitDir, { recursive: true });
    await NodeFS.writeFile(
      NodePath.join(homeGitDir, "config"),
      '[remote "origin"]\n\turl = https://github.com/example/home-dots.git\n',
    );
    const homeCwd =
      process.platform === "darwin" || process.platform === "win32" ? home.toUpperCase() : home;
    await write(NodePath.join(home, ".claude", "projects", "p", "a.jsonl"), [
      { ...claudeTurn("m1", "2026-11-20T01:00:00Z", "sess-home-agent"), cwd: homeCwd },
      { ...claudeTurn("m2", "2026-11-20T02:00:00Z", "sess-my-app"), cwd: projectDir },
    ]);
    const agentDirectoryFile = NodePath.join(dataDir, "agent-directory.json");
    const paseo = {
      agents: {
        list: async () => ({
          entries: [
            {
              agent: {
                id: "ag-home",
                title: "Home scratch",
                provider: "pi",
                cwd: homeCwd,
                labels: {},
                archivedAt: "2026-11-20T03:00:00Z",
                persistence: { sessionId: "sess-home-agent" },
              },
              project: null,
            },
          ],
          pageInfo: { nextCursor: null, hasMore: false },
        }),
      },
    };
    const plugin = createUsageService({
      home,
      environment: {},
      dataDir,
      fetchJson: async () => rates,
      now: () => Date.parse("2026-11-26T12:00:00Z"),
      agentDirectoryFile,
    });
    const summary = await plugin.readSummary(input, paseo);

    expect(summary.projects?.["dir:my-app"]).toMatchObject({ name: "my-app", sessions: 1 });
    expect(summary.projects?.["git:github.com/example/home-dots"]).toBeUndefined();
    expect(summary.buckets.some((b) => b.agent === "ag-home" && b.project === null)).toBe(true);
  });

  it("excludes home git worktrees and replaces stale home-rooted memory entries", async () => {
    const fs: ProjectFileSystem = { statSync, readFileSync };
    const mainRepo = NodePath.join(dataDir, "dotfiles-repo");
    const wtGitDir = NodePath.join(mainRepo, ".git", "worktrees", "home");
    const appDir = NodePath.join(home, "my-app");
    const staleHomeProject = {
      key: "git:github.com/example/home-dots",
      name: "home-dots",
      root: home,
      remote: null,
    };
    await NodeFS.mkdir(wtGitDir, { recursive: true });
    await NodeFS.mkdir(appDir, { recursive: true });
    await NodeFS.writeFile(
      NodePath.join(mainRepo, ".git", "config"),
      '[remote "origin"]\n\turl = https://github.com/example/home-dots.git\n',
    );
    await NodeFS.writeFile(NodePath.join(wtGitDir, "commondir"), "../..\n");
    await NodeFS.writeFile(NodePath.join(home, ".git"), `gitdir: ${wtGitDir}\n`);

    const staleHomeWorktree = {
      key: "git:github.com/example/home-dots",
      name: "home-dots",
      root: mainRepo,
      remote: null,
    };
    const memory = new Map([
      [home, staleHomeWorktree],
      [appDir, staleHomeProject],
    ]);
    const options = {
      find: createProjectFinder(fs, NodePath.join(dataDir, "no-ssh-config"), home),
      fs,
      memory,
      home,
      conventions: { paseoWorktrees: NodePath.join(dataDir, "wt"), t3Home: NodePath.join(dataDir, "t3") },
    };
    const resolver = createProjectResolver(options);
    resolver.prime([home]);
    resolver.remember(home);
    expect(resolver.resolve(home)).toBeNull();
    expect(memory.has(home)).toBe(false);
    expect(resolver.resolve(NodePath.join(options.conventions.paseoWorktrees, paseoWorktreeId(mainRepo), "feat"))).toBeNull();
    expect(resolver.resolve(appDir)).toMatchObject({ key: "dir:my-app", name: "my-app", root: appDir });

    // Switch home from worktree to a regular home .git dir so appDir resolves to a folder project.
    await NodeFS.rm(NodePath.join(home, ".git"));
    await NodeFS.mkdir(NodePath.join(home, ".git"), { recursive: true });
    const afterCleanup = createProjectResolver(options);
    afterCleanup.remember(appDir);
    expect(memory.get(appDir)).toMatchObject({ key: "dir:my-app", name: "my-app", root: appDir });

    await NodeFS.rm(appDir, { recursive: true, force: true });
    const afterDelete = createProjectResolver(options);
    expect(afterDelete.resolve(appDir)).toMatchObject({ key: "dir:my-app", name: "my-app", root: appDir });
  });

  it("lists each counted session with the buckets, tokens and first record it has when asked", async () => {
    await write(NodePath.join(home, ".claude", "projects", "p", "a.jsonl"), [
      claudeTurn("m1", "2026-11-20T01:00:00Z"),
      claudeTurn("m2", "2026-11-20T03:30:00Z"),
      claudeTurn("m3", "2026-11-20T03:45:00Z"),
    ]);
    await write(NodePath.join(home, ".claude", "projects", "p", "fork.jsonl"), [
      claudeTurn("m2", "2026-11-20T03:30:00Z", "s-fork"),
      claudeTurn("m4", "2026-11-20T05:00:00Z", "s-fork"),
    ]);
    await write(
      NodePath.join(home, ".codex", "sessions", "2026", "11", "20", "rollout.jsonl"),
      codexRollout("c1", "2026-11-20T03:00:00Z"),
    );

    const summary = await service().readSummary({
      since: "2026-11-20T00:00:00Z",
      until: "2026-11-21T00:00:00Z",
      resolution: "hour",
      timeZone: "UTC",
      sessionPresence: true,
    });

    const presence = (summary.sessionPresence ?? [])
      .map((s) => [s.provider, s.sessionId, s.buckets])
      .sort((a, b) => String(a[1]).localeCompare(String(b[1])));
    expect(presence).toEqual([
      ["codex", "c1", ["2026-11-20T03"]],
      ["claude", "s-fork", ["2026-11-20T05"]],
      ["claude", "s1", ["2026-11-20T01", "2026-11-20T03"]],
    ]);
    expect(summary.sessionPresence?.[0]?.attribution).toEqual(
      expect.objectContaining({ agent: null, inherited: false }),
    );

    // The copied m2 turn counts for s1 alone, so the sessions' tokens add up to the buckets'.
    const s1 = summary.sessionPresence?.find((s) => s.sessionId === "s1");
    expect(s1?.firstAtMs).toEqual([
      Date.parse("2026-11-20T01:00:00Z"),
      Date.parse("2026-11-20T03:30:00Z"),
    ]);
    const [first = 0, second = 0] = s1?.tokens ?? [];
    expect(second).toBe(2 * first);
    const counted = summary.buckets.reduce(
      (sum, { totals }) =>
        sum +
        totals.uncachedInputTokens +
        totals.cachedInputTokens +
        totals.cacheCreationTokens +
        totals.outputTokens,
      0,
    );
    expect(first).toBeGreaterThan(0);
    expect(
      summary.sessionPresence?.flatMap((s) => s.tokens ?? []).reduce((sum, n) => sum + n, 0),
    ).toBe(counted);
  });

  it("lists a session's tokens as counted when a fork holds a fuller copy of its turn", async () => {
    const at = "2026-11-20T01:00:00Z";
    await write(NodePath.join(home, ".claude", "projects", "p", "a.jsonl"), [
      claudeTurn("m1", at, "s1", 400),
    ]);
    await write(NodePath.join(home, ".claude", "projects", "p", "fork.jsonl"), [
      claudeTurn("m1", at, "s-fork", 1_000),
    ]);
    const summary = await service().readSummary({ ...input, sessionPresence: true });

    expect(summary.buckets.map(({ totals }) => totals.outputTokens)).toEqual([1_000]);
    expect(summary.sessionPresence).toMatchObject([{ sessionId: "s1", tokens: [1_000] }]);
  });

  it("lists a session's tool calls apart in an hour before it reports tokens", async () => {
    const [meta, turn, tokens] = codexRollout("c1", "2026-11-20T01:58:00Z");
    await write(NodePath.join(home, ".codex", "sessions", "2026", "11", "20", "rollout.jsonl"), [
      meta,
      turn,
      {
        type: "response_item",
        timestamp: "2026-11-20T01:59:00Z",
        payload: { type: "function_call", name: "shell", call_id: "call-1", arguments: "{}" },
      },
      {
        type: "response_item",
        timestamp: "2026-11-20T01:59:30Z",
        payload: { type: "function_call_output", call_id: "call-1", output: "12345678" },
      },
      { ...tokens, timestamp: "2026-11-20T02:01:00Z" },
    ]);
    const summary = await service().readSummary({
      ...input,
      resolution: "hour",
      timeZone: "UTC",
      sessionPresence: true,
    });

    expect(summary.activityBuckets).toMatchObject([{ bucket: "2026-11-20T01", calls: 1 }]);
    expect(summary.sessionPresence).toMatchObject([{ sessionId: "c1", buckets: ["2026-11-20T02"] }]);
    expect(summary.toolPresence).toMatchObject([
      {
        provider: "codex",
        sessionId: "c1",
        buckets: ["2026-11-20T01"],
        calls: [1],
        results: [2],
        firstAtMs: [Date.parse("2026-11-20T01:59:00Z")],
      },
    ]);
  });

  it("reads Grok, Pi, OpenCode, Cursor (and signed-out error), and Muse", async () => {
    await write(NodePath.join(home, ".grok", "sessions", "proj", "g1", "updates.jsonl"), [
      {
        params: {
          sessionId: "g1",
          _meta: { agentTimestampMs: Date.parse("2026-11-20T02:00:00Z") },
          update: {
            sessionUpdate: "turn_completed",
            prompt_id: "p1",
            usage: { inputTokens: 100, outputTokens: 10, costUsdTicks: 10_000_000_000 },
          },
        },
      },
    ]);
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
    await write(
      NodePath.join(home, ".local", "share", "opencode", "storage", "message", "s1", "m1.json"),
      [
        {
          role: "assistant",
          modelID: "glm-5",
          providerID: "zhipu",
          time: { created: Date.parse("2026-11-20T02:00:00Z") },
          cost: 0.5,
          tokens: { input: 10, output: 5 },
        },
      ],
    );

    const token = `h.${Buffer.from(JSON.stringify({ sub: "u1" })).toString("base64url")}.s`;
    const cursorApi =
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

    const summary = await service({ CURSOR_TOKEN: token }, cursorApi(200)).readSummary(input);
    expect(summary.buckets).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ provider: "grok", costUsd: 1 }),
        expect.objectContaining({ provider: "pi", model: "deepseek/deepseek-v4-pro", costUsd: 0.25 }),
        expect.objectContaining({ provider: "opencode", model: "glm-5", costUsd: 0.5 }),
        expect.objectContaining({ provider: "cursor", model: "gpt-5.2-high", costUsd: 2.5 }),
      ]),
    );

    const refused = await service({ CURSOR_TOKEN: token }, cursorApi(401)).readSummary(input);
    expect(refused.sources).toContainEqual(
      expect.objectContaining({ provider: "cursor", status: "failed" }),
    );

    // Muse parser sanity check
    const museLine = JSON.stringify({
      schema_version: 1,
      record_type: "event",
      payload_type: "runtime.session",
      payload_schema_version: 1,
      id: "e1",
      recorded_at: 1_795_000_000_000_000,
      stream: { kind: "session", id: "ms1" },
      payload: {
        event: {
          kind: "model_completed",
          model: "muse-spark",
          usage: {
            input_tokens: 100,
            output_tokens: 20,
            cache_read_tokens: 30,
            cache_write_tokens: 10,
            reasoning_tokens: 5,
          },
        },
      },
    });
    expect(museUsageFormat.parseLine(museLine, undefined)).toEqual([
      expect.objectContaining({
        provider: "muse",
        model: "muse-spark",
        totals: {
          uncachedInputTokens: 60,
          cachedInputTokens: 30,
          cacheCreationTokens: 10,
          outputTokens: 20,
          reasoningTokens: 5,
        },
      }),
    ]);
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
        model: "mistral-vibe/deepseek-v4-1-flash-1017",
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

  it("counts Kilo Code database usage and reports its source", async () => {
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

    const summary = await service().readSummary(input);

    expect(summary.buckets).toEqual([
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
  });

  it("resumes incremental Copilot scans across appended events and counts OMP/Kilo tool activity", async () => {
    const workDir = NodePath.join(root, "work-proj");
    await NodeFS.mkdir(workDir, { recursive: true });
    const copilotEvents = NodePath.join(home, ".copilot", "session-state", "cs-inc", "events.jsonl");
    const firstBatch = [
      {
        type: "session.start",
        timestamp: "2026-11-20T00:30:00Z",
        data: { sessionId: "cs-inc", context: { cwd: workDir } },
      },
      {
        type: "session.usage_record",
        id: "evt-1",
        timestamp: "2026-11-20T01:00:00Z",
        data: {
          usage: {
            model: "gpt-6-luna",
            inputTokens: 200,
            outputTokens: 50,
            accounting: { sourceSessionId: "cs-inc", usageId: "u-1" },
          },
        },
      },
    ];
    await write(copilotEvents, firstBatch);

    await write(NodePath.join(home, ".omp", "agent", "sessions", "proj", "act.jsonl"), [
      { type: "session", id: "omp-act", timestamp: "2026-11-20T01:00:00Z", cwd: workDir },
      {
        type: "model_usage",
        id: "mu-1",
        parentId: null,
        timestamp: "2026-11-20T01:01:00Z",
        purpose: "title",
        api: "anthropic-messages",
        provider: "anthropic",
        model: "claude-haiku-4-5",
        usage: { input: 300, output: 30, cacheRead: 0, cacheWrite: 0, cost: { total: 0.01 } },
        stopReason: "stop",
      },
      {
        type: "message",
        id: "m-tool-1",
        timestamp: "2026-11-20T01:02:00Z",
        message: {
          role: "assistant",
          content: [{ type: "toolCall", id: "omp-call-1", name: "bash", arguments: { command: "ls" } }],
        },
      },
      {
        type: "message",
        id: "m-res-1",
        timestamp: "2026-11-20T01:02:01Z",
        message: { role: "toolResult", toolCallId: "omp-call-1", toolName: "bash", isError: true, content: "err" },
      },
    ]);

    const kiloDir = NodePath.join(home, ".local", "share", "kilo");
    await NodeFS.mkdir(kiloDir, { recursive: true });
    const kilo = new DatabaseSync(NodePath.join(kiloDir, "kilo.db"));
    kilo.exec(
      "CREATE TABLE message (id TEXT, session_id TEXT, time_created INTEGER, data TEXT);" +
        "CREATE TABLE session (id TEXT, directory TEXT, parent_id TEXT);" +
        "CREATE TABLE part (id TEXT, session_id TEXT, time_created INTEGER, data TEXT);",
    );
    kilo.prepare("INSERT INTO session VALUES (?, ?, ?)").run("ks-act", workDir, null);
    kilo
      .prepare("INSERT INTO part VALUES (?, ?, ?, ?)")
      .run(
        "kp-act",
        "ks-act",
        Date.parse("2026-11-20T02:00:00Z"),
        JSON.stringify({
          type: "tool",
          tool: "read",
          callID: "k-call-1",
          state: {
            status: "completed",
            time: {
              start: Date.parse("2026-11-20T02:00:00Z"),
              end: Date.parse("2026-11-20T02:00:01Z"),
            },
            input: { filePath: "a.ts" },
          },
        }),
      );
    kilo.close();

    const svc = service();
    const initial = await svc.readSummary(input);
    expect(initial.buckets).toContainEqual(
      expect.objectContaining({
        provider: "copilot",
        model: "gpt-6-luna",
        project: "dir:work-proj",
        records: 1,
      }),
    );
    expect(initial.buckets).toContainEqual(
      expect.objectContaining({
        provider: "omp",
        model: "anthropic/claude-haiku-4-5",
        project: "dir:work-proj",
        records: 1,
        costUsd: 0.01,
      }),
    );
    expect(initial.activityBuckets).toContainEqual(
      expect.objectContaining({ provider: "omp", kind: "tool", name: "bash", calls: 1, errors: 1 }),
    );
    expect(initial.activityBuckets).toContainEqual(
      expect.objectContaining({ provider: "kilo", kind: "tool", name: "read", calls: 1, durationMs: 1000 }),
    );

    // Append a replayed usageId (different event id) and a genuinely new event without repeating session.start.
    const appended = [
      {
        type: "session.usage_record",
        id: "evt-1-replay",
        timestamp: "2026-11-20T01:00:05Z",
        data: {
          usage: {
            model: "gpt-6-luna",
            inputTokens: 200,
            outputTokens: 50,
            accounting: { sourceSessionId: "cs-inc", usageId: "u-1" },
          },
        },
      },
      {
        type: "session.usage_record",
        id: "evt-2",
        timestamp: "2026-11-20T01:05:00Z",
        data: {
          usage: {
            model: "gpt-6-luna",
            inputTokens: 400,
            outputTokens: 100,
            accounting: { sourceSessionId: "cs-inc", usageId: "u-2" },
          },
        },
      },
    ];
    await NodeFS.appendFile(
      copilotEvents,
      `${appended.map((line) => JSON.stringify(line)).join("\n")}\n`,
    );

    const resumed = await svc.readSummary(input);
    expect(resumed.buckets).toContainEqual(
      expect.objectContaining({
        provider: "copilot",
        model: "gpt-6-luna",
        project: "dir:work-proj",
        records: 2,
        totals: expect.objectContaining({ uncachedInputTokens: 600, outputTokens: 150 }),
      }),
    );
    expect(resumed.sources).toContainEqual(
      expect.objectContaining({ provider: "copilot", status: "ok", sessions: 1, scannedFiles: 1 }),
    );
  });

  it("attributes Antigravity conversations across plugin-wrapped agents, worktree cwd, and parent chains across restarts", async () => {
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
    await NodeFS.writeFile(NodePath.join(repoB, ".git", "worktrees", "wt-b", "commondir"), "../..\n");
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
              project: { checkout: { mainRepoRoot: repoA }, workspaceName: "main" },
            },
          ],
          pageInfo: { nextCursor: null, hasMore: false },
        }),
      },
    };

    const firstService = service();
    const first = await firstService.readSummary(input, paseo);
    await firstService.flush();
    expect(Object.keys(first.projects ?? {}).sort()).toEqual([
      "git:github.com/org/repo-a",
      "git:github.com/org/repo-b",
    ]);
    expect(first.agents?.["ag-1"]).toMatchObject({ sessions: 2, childSessions: 1 });

    await NodeFS.rm(worktreeB, { recursive: true, force: true });
    const second = await service().readSummary(input, paseo);
    expect(Object.keys(second.projects ?? {}).sort()).toEqual([
      "git:github.com/org/repo-a",
      "git:github.com/org/repo-b",
    ]);
  });

  it("preserves deleted transcripts across restarts, reads incremental appends, and dedupes archived/zst Codex rollouts", async () => {
    const claudeFile = NodePath.join(home, ".claude", "projects", "p", "a.jsonl");
    await write(claudeFile, [claudeTurn("m1", "2026-11-20T01:00:00Z")]);
    const usage = service();
    await usage.readSummary(input);
    await NodeFS.appendFile(
      claudeFile,
      `${JSON.stringify(claudeTurn("m2", "2026-11-20T02:00:00Z"))}\n`,
    );
    expect((await usage.readSummary(input)).buckets[0]?.records).toBe(2);
    await flushAll();
    await NodeFS.rm(claudeFile);

    const afterDelete = await service().readSummary(input);
    expect(afterDelete.buckets[0]?.records).toBe(2);

    const plain = NodePath.join(home, ".codex", "sessions", "rollout.jsonl");
    const rollout = codexRollout("c1", "2026-11-20T03:00:00Z");
    await write(plain, rollout);
    await write(NodePath.join(home, ".codex", "archived_sessions", "rollout.jsonl"), rollout);
    const beforeZst = await service().readSummary(input);
    expect(beforeZst.buckets.find((b) => b.provider === "codex")?.records).toBe(1);

    await NodeFS.writeFile(
      `${plain}.zst`,
      zstdCompressSync(Buffer.from(rollout.map((l) => `${JSON.stringify(l)}\n`).join(""))),
    );
    await NodeFS.rm(plain);
    const afterZst = await service().readSummary(input);
    expect(afterZst.buckets.find((b) => b.provider === "codex")?.records).toBe(1);
  });

  it("migrates v4 cache preserving deleted history while backfilling live activity, and never clobbers cache on transient EBUSY", async () => {
    const livePath = NodePath.join(root, "live.jsonl");
    const deletedPath = NodePath.join(root, "deleted.jsonl");
    await write(livePath, [claudeTurn("m1", "2026-12-10T10:00:00.000Z", "sess-live", 50)]);
    const stat = await NodeFS.stat(livePath);

    const formats = new Map([[claudeUsageFormat.provider, claudeUsageFormat]]);
    const baseRec = {
      provider: "claude" as const,
      timestampMs: Date.parse("2026-12-10T10:00:00.000Z"),
      model: "claude-opus-5-5",
      sessionId: "sess-live",
      totals: {
        uncachedInputTokens: 100,
        cachedInputTokens: 0,
        cacheCreationTokens: 0,
        outputTokens: 50,
        reasoningTokens: 0,
      },
      reportedCostUsd: null,
      speed: "standard" as const,
      dedupeKey: "k:1",
    };
    const baseV5 = JSON.parse(
      encodeScanCache(
        new Map<string, CachedFile>([
          [
            livePath,
            {
              provider: "claude",
              size: stat.size,
              mtimeMs: stat.mtimeMs,
              records: [baseRec],
              tailRecords: [],
              malformedRecords: [],
              position: { resumeOffset: stat.size, guardLength: 0, guardHash: 0, state: null },
            },
          ],
          [
            deletedPath,
            {
              provider: "claude",
              size: 200,
              mtimeMs: Date.parse("2026-12-09T10:00:00.000Z"),
              records: [{ ...baseRec, sessionId: "sess-deleted", dedupeKey: "del:1" }],
              tailRecords: [],
              malformedRecords: [],
              position: { resumeOffset: 200, guardLength: 0, guardHash: 0, state: null },
            },
          ],
        ]),
        new Map(),
      ),
    );
    delete baseV5.activities;
    baseV5.version = 4;

    const v4Path = NodePath.join(root, PREVIOUS_SCAN_CACHE_FILE_NAME);
    const v5Path = NodePath.join(root, SCAN_CACHE_FILE_NAME);
    await NodeFS.writeFile(v4Path, JSON.stringify(baseV5), "utf8");

    const codec = {
      empty: (): ScanState => ({ files: new Map(), projects: new Map() }),
      decode: (text: string) => decodeScanCache(text, formats),
      encode: ({ files, projects }: ScanState) => encodeScanCache(files, projects),
      copy: ({ files, projects }: ScanState) => ({
        files: new Map(files),
        projects: new Map(projects),
      }),
      same: (a: ScanState, b: ScanState) =>
        sameEntries(a.files, b.files) && sameEntries(a.projects, b.projects),
    };

    const migrated = new CacheFile<ScanState>(v5Path, codec, [v4Path]);
    const loaded = await migrated.load();
    const scanned = await scanTranscriptDir(
      loaded.files,
      claudeUsageFormat,
      root,
      Date.parse("2026-12-01T00:00:00.000Z"),
      false,
    );
    const byPath = new Map((scanned.files ?? []).map((f) => [f.path, f]));
    expect(byPath.get(deletedPath)?.records[0]?.sessionId).toBe("sess-deleted");
    expect(byPath.get(livePath)?.activities?.some((a) => a.name === "Bash")).toBe(true);
    migrated.saveLater(loaded);
    await migrated.flush();
    const persistedText = await NodeFS.readFile(v5Path, "utf8");
    expect(JSON.parse(persistedText).version).toBe(5);

    // Transient EBUSY must not overwrite disk and must retry on next load.
    let failReads = true;
    const flaky = new CacheFile<ScanState>(v5Path, codec, [], async (filePath, enc) => {
      if (failReads) throw Object.assign(new Error("busy"), { code: "EBUSY" });
      return NodeFS.readFile(filePath, enc);
    });
    const failed = await flaky.load();
    expect(failed.files.size).toBe(0);
    flaky.saveLater(failed);
    await flaky.flush();
    expect(await NodeFS.readFile(v5Path, "utf8")).toBe(persistedText);
    failReads = false;
    expect((await flaky.load()).files.size).toBe(2);
  });

  it("walks symlinked folders once, stops at link loops, and preserves OpenCode usage on WITHOUT ROWID parts", async () => {
    const linkRoot = NodePath.join(root, "links");
    await NodeFS.mkdir(NodePath.join(linkRoot, "real"), { recursive: true });
    await NodeFS.writeFile(NodePath.join(linkRoot, "real", "one.jsonl"), "");
    await NodeFS.symlink(
      NodePath.join(linkRoot, "real"),
      NodePath.join(linkRoot, "same"),
      "junction",
    );
    await NodeFS.symlink(linkRoot, NodePath.join(linkRoot, "real", "loop"), "junction");
    const listed = await listTranscriptFiles(linkRoot, 0);
    expect(listed.files).toHaveLength(1);
    expect(listed.failedPaths).toBe(0);

    const ocDir = NodePath.join(root, "oc");
    await NodeFS.mkdir(ocDir, { recursive: true });
    const db = new DatabaseSync(NodePath.join(ocDir, "opencode.db"));
    db.exec(`
      CREATE TABLE session (id TEXT PRIMARY KEY, directory TEXT);
      CREATE TABLE message (id TEXT PRIMARY KEY, session_id TEXT, time_created INTEGER, data TEXT);
      CREATE TABLE part (id TEXT PRIMARY KEY, session_id TEXT, time_created INTEGER, data TEXT) WITHOUT ROWID;
    `);
    const ts = Date.parse("2026-04-10T14:00:00Z");
    db.prepare("INSERT INTO session VALUES (?, ?)").run("oc-s1", "/work/repo");
    db.prepare("INSERT INTO message VALUES (?, ?, ?, ?)").run(
      "m1",
      "oc-s1",
      ts,
      JSON.stringify({ role: "assistant", modelID: "claude-sonnet-4-5", tokens: { input: 200, output: 80 } }),
    );
    db.prepare("INSERT INTO part VALUES (?, ?, ?, ?)").run(
      "p1",
      "oc-s1",
      ts + 50,
      JSON.stringify({
        type: "tool",
        tool: "bash",
        callID: "c1",
        state: { status: "completed", time: { start: ts + 50, end: ts + 250 } },
      }),
    );
    db.close();

    const read = await readOpenCodeUsage(ocDir, ts - 1000);
    expect(read.error).toBe(false);
    expect(read.files[0]?.records).toHaveLength(1);
    expect(read.files[0]?.activities).toHaveLength(1);

    // ActivityAggregator tracks durationCount separately and skips base64 in payload token estimates.
    const agg = new ActivityAggregator({
      timeZone: "UTC",
      resolution: "day",
      sinceMs: Date.parse("2026-04-10T00:00:00Z"),
      untilMs: Date.parse("2026-04-11T00:00:00Z"),
    });
    agg.add({
      provider: "opencode",
      timestampMs: ts,
      sessionId: "s1",
      kind: "tool",
      name: "bash",
      calls: 1,
      errors: 0,
      durationMs: 300,
      dedupeKey: "k1",
    });
    agg.add({
      provider: "opencode",
      timestampMs: ts + 1000,
      sessionId: "s1",
      kind: "tool",
      name: "bash",
      calls: 1,
      errors: 0,
      dedupeKey: "k2",
    });
    expect(agg.finish()[0]).toMatchObject({ calls: 2, durationMs: 300, durationCount: 1 });
    expect(
      estimatePayloadTokens([
        { type: "text", text: "a".repeat(80) },
        { type: "image", data: "x".repeat(40_000) },
      ]),
    ).toBeLessThan(100);
  });

  it("lists Antigravity activity logs directly, invalidates DB cache on WAL changes, and caches ancestor project lookups", async () => {
    // 1. listAntigravityActivityFiles reads only <brain>/<id>/.system_generated/logs/transcript.jsonl
    const brain = NodePath.join(root, "brain");
    const recentLog = NodePath.join(brain, "conv-recent", ".system_generated", "logs", "transcript.jsonl");
    const oldLog = NodePath.join(brain, "conv-old", ".system_generated", "logs", "transcript.jsonl");
    const ignoredStepLog = NodePath.join(brain, "conv-recent", ".system_generated", "steps", "1", "transcript.jsonl");
    await NodeFS.mkdir(NodePath.dirname(recentLog), { recursive: true });
    await NodeFS.mkdir(NodePath.dirname(oldLog), { recursive: true });
    await NodeFS.mkdir(NodePath.dirname(ignoredStepLog), { recursive: true });
    await NodeFS.mkdir(NodePath.join(brain, "conv-no-logs"), { recursive: true });
    await NodeFS.writeFile(NodePath.join(brain, "stray.txt"), "x");
    await NodeFS.writeFile(recentLog, "{}");
    await NodeFS.writeFile(oldLog, "{}");
    await NodeFS.writeFile(ignoredStepLog, "{}");
    const oldDate = new Date("2026-01-01T00:00:00Z");
    await NodeFS.utimes(oldLog, oldDate, oldDate);

    const listed = await listAntigravityActivityFiles(brain, Date.parse("2026-04-01T00:00:00Z"));
    expect(listed.failedPaths).toBe(0);
    expect(listed.files.map((file) => file.path)).toEqual([recentLog]);
    expect(listed.walked).toEqual(expect.arrayContaining([recentLog, oldLog]));
    expect(listed.walked).not.toContain(ignoredStepLog);
    const missingBrain = await listAntigravityActivityFiles(NodePath.join(root, "missing-brain"), 0);
    expect(missingBrain.failedPaths).toBe(1);

    // 2. createAntigravityReader reuses cached resolution across windows and invalidates on WAL changes
    const convDir = NodePath.join(root, "ag-convs");
    await NodeFS.mkdir(convDir, { recursive: true });
    const dbPath = NodePath.join(convDir, "session-a.db");
    const day1 = Date.parse("2026-04-10T10:00:00Z");
    const day2 = Date.parse("2026-04-12T10:00:00Z");
    const agStep = (id: string, tsMs: number) => [
      ...protoBytes(9, [...protoNumber(2, 100), ...protoText(11, id)]),
      ...protoBytes(8, protoNumber(1, tsMs / 1000)),
      ...protoBytes(24, protoText(12, "Gemini 4 Neon (High)")),
    ];
    seedAntigravityDatabase(dbPath, {
      steps: [
        [0, agStep("m1", day1)],
        [1, agStep("m2", day2)],
      ],
    });
    const reader = createAntigravityReader();
    const first = await reader([convDir], day1 - 1000);
    expect(first.files[0]?.records).toHaveLength(2);
    const narrower = await reader([convDir], day2 - 1000);
    expect(narrower.files[0]?.records).toHaveLength(1);

    // Appending in WAL mode while the writer holds the connection keeps -wal on disk and invalidates the fingerprint.
    const walDb = new DatabaseSync(dbPath);
    try {
      walDb.exec("PRAGMA journal_mode=WAL;");
      walDb
        .prepare("INSERT INTO steps (idx, metadata) VALUES (?, ?)")
        .run(2, new Uint8Array(agStep("m3", day2 + 60_000)));
      const updated = await reader([convDir], day2 - 1000);
      expect(updated.files[0]?.records).toHaveLength(2);
    } finally {
      walDb.close();
    }

    // 3. createProjectFinder caches ancestor walks and .git/config reads across sibling subdirs
    const repoRoot = NodePath.resolve(root, "repo");
    const gitDir = NodePath.join(repoRoot, ".git");
    const gitConfig = NodePath.join(gitDir, "config");
    let statCalls = 0;
    let configReads = 0;
    const stubFs: ProjectFileSystem = {
      statSync(filePath) {
        statCalls += 1;
        if (filePath === gitDir) return { isDirectory: () => true, isFile: () => false };
        throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
      },
      readFileSync(filePath) {
        if (filePath === gitConfig) {
          configReads += 1;
          return '[remote "origin"]\n\turl = https://github.com/acme/demo.git\n';
        }
        throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
      },
    };
    const find = createProjectFinder(stubFs, NodePath.join(root, "no-ssh-config"));
    const a = find(NodePath.join(repoRoot, "packages", "a", "src"));
    const callsAfterFirst = statCalls;
    const b = find(NodePath.join(repoRoot, "packages", "a", "tests"));
    const c = find(NodePath.join(repoRoot, "packages", "b"));
    expect(a?.key).toBe("git:github.com/acme/demo");
    expect(b).toEqual(a);
    expect(c).toEqual(a);
    expect(configReads).toBe(1);
    // Sibling lookups stop at the cached `packages/a` and `packages` ancestors (1 stat each).
    expect(statCalls - callsAfterFirst).toBe(2);
  });

  describe("Antigravity databases closed in WAL mode", () => {
    const at = Date.parse("2026-04-10T10:00:00Z");
    const step = (id: string) => [
      ...protoBytes(9, [...protoNumber(2, 100), ...protoText(11, id)]),
      ...protoBytes(8, protoNumber(1, at / 1000)),
      ...protoBytes(24, protoText(12, "Gemini 4 Neon (High)")),
    ];
    const addStep = (db: DatabaseSync, idx: number) =>
      db
        .prepare("INSERT INTO steps (idx, metadata) VALUES (?, ?)")
        .run(idx, new Uint8Array(step(`m${idx}`)));

    /** Fails like Apple's SQLite, which Bun uses on macOS, when a WAL database has no -wal file. */
    const appleSqlite = (onImmutableOpen: () => void = () => {}) =>
      Promise.resolve({
        DatabaseSync: class extends DatabaseSync {
          constructor(path: string, options?: { readOnly?: boolean }) {
            if (path.startsWith("file:")) onImmutableOpen();
            else if (!existsSync(`${path}-wal`)) throw new Error("unable to open database file");
            super(path, options);
          }
        },
      });

    let folder: string;
    let dbPath: string;
    beforeEach(async () => {
      folder = NodePath.join(root, "conversations");
      dbPath = NodePath.join(folder, "session #1 %41.db");
      await NodeFS.mkdir(folder, { recursive: true });
      seedAntigravityDatabase(dbPath, { steps: [[0, step("m0")]] });
    });
    const closeInWalMode = () => {
      const db = new DatabaseSync(dbPath);
      db.exec("PRAGMA journal_mode = WAL");
      addStep(db, 1);
      db.close();
      expect(existsSync(`${dbPath}-wal`)).toBe(false);
    };

    it("reads one that the runtime's SQLite cannot open read-only", async () => {
      closeInWalMode();
      const { files, errors } = await createAntigravityReader(new Map(), () => appleSqlite())(
        [folder],
        0,
      );
      expect(errors).toEqual([]);
      expect(files[0]?.records).toHaveLength(2);
    });

    it.each(["stays open", "closes again"])(
      "reads it again later when a session writes to it during the read and %s",
      async (writer) => {
        closeInWalMode();
        let session: DatabaseSync | null = null;
        let writes = 0;
        const read = createAntigravityReader(new Map(), () =>
          appleSqlite(() => {
            if (writes++ > 0) return;
            session = new DatabaseSync(dbPath);
            addStep(session, 2);
            if (writer === "closes again") session.close();
          }),
        );
        try {
          const during = await read([folder], 0);
          expect(during.errors).toEqual([dbPath]);
          const after = await read([folder], 0);
          expect(after.errors).toEqual([]);
          expect(after.files[0]?.records).toHaveLength(3);
        } finally {
          if (writer === "stays open") session!.close();
        }
      },
    );

    it("does not read past the lock of a database that is not in WAL mode", async () => {
      const session = new DatabaseSync(dbPath);
      try {
        session.exec("BEGIN EXCLUSIVE");
        const { files, errors } = await createAntigravityReader()([folder], 0);
        expect(errors).toEqual([dbPath]);
        expect(files).toEqual([]);
      } finally {
        session.close();
      }
    });
  });

  it("attributes deleted Paseo worktrees from custom worktrees.root using projects.json and names wks_* clones from their git remote", async () => {
    const repoA = NodePath.join(root, "repos", "alpha-app");
    const repoB = NodePath.join(root, "repos", "beta-lib");
    const customWorktrees = NodePath.join(root, "custom-paseo-worktrees");
    const paseoHome = NodePath.join(home, ".paseo");
    const clonedWorkspace = NodePath.join(paseoHome, "workspaces", "wks_a65b58b686ff2284");
    const customLocalClone = NodePath.join(root, "my-custom-folder");

    for (const [dir, remoteUrl] of [
      [repoA, "https://github.com/acme/alpha-app.git"],
      [repoB, "https://github.com/acme/beta-lib.git"],
      [clonedWorkspace, "https://github.com/acme/token-tally-hub.git"],
      [customLocalClone, "https://github.com/acme/token-tally-hub.git"],
    ] as const) {
      await NodeFS.mkdir(NodePath.join(dir, ".git"), { recursive: true });
      await NodeFS.writeFile(
        NodePath.join(dir, ".git", "config"),
        `[remote "origin"]\n\turl = ${remoteUrl}\n`,
      );
    }

    await NodeFS.mkdir(NodePath.join(paseoHome, "projects"), { recursive: true });
    await NodeFS.writeFile(
      NodePath.join(paseoHome, "config.json"),
      JSON.stringify({ worktrees: { root: customWorktrees } }),
    );
    await NodeFS.writeFile(
      NodePath.join(paseoHome, "projects", "projects.json"),
      JSON.stringify([
        { projectId: "p-a", rootPath: repoA, displayName: "alpha-app" },
        { projectId: "p-b", rootPath: repoB, displayName: "beta-lib" },
      ]),
    );

    const deletedCustomWt = NodePath.join(customWorktrees, paseoWorktreeId(repoA), "feat-a");
    const deletedDefaultWt = NodePath.join(paseoHome, "worktrees", paseoWorktreeId(repoB), "feat-b");

    await write(NodePath.join(home, ".claude", "projects", "p", "wt.jsonl"), [
      { ...claudeTurn("m-a", "2026-11-20T01:00:00Z", "s-a"), cwd: deletedCustomWt },
      { ...claudeTurn("m-b", "2026-11-20T02:00:00Z", "s-b"), cwd: deletedDefaultWt },
      { ...claudeTurn("m-w", "2026-11-20T03:00:00Z", "s-w"), cwd: clonedWorkspace },
    ]);

    const summary = await service().readSummary({
      since: "2026-11-20T00:00:00Z",
      until: "2026-11-21T00:00:00Z",
      resolution: "hour",
      timeZone: "UTC",
    });

    expect(summary.projects).toMatchObject({
      "git:github.com/acme/alpha-app": { name: "alpha-app", sessions: 1 },
      "git:github.com/acme/beta-lib": { name: "beta-lib", sessions: 1 },
      "git:github.com/acme/token-tally-hub": { name: "token-tally-hub", sessions: 1 },
    });
    expect(summary.buckets.every((b) => b.project !== undefined)).toBe(true);

    // Normal custom-named local checkouts keep their folder basename.
    const find = createProjectFinder();
    expect(find(clonedWorkspace)?.name).toBe("token-tally-hub");
    expect(find(customLocalClone)?.name).toBe("my-custom-folder");
  });

  it("strips embedded credentials, query, and fragment from exposed project remotes", async () => {
    const repoHttps = NodePath.join(root, "repos", "secret-https");
    const repoToken = NodePath.join(root, "repos", "secret-token");
    const repoSsh = NodePath.join(root, "repos", "secret-ssh");
    const repoScp = NodePath.join(root, "repos", "secret-scp");
    const repoScpSpecial = NodePath.join(root, "repos", "secret-scp-special");
    const repoScpSpaceAt = NodePath.join(root, "repos", "secret-scp-space-at");

    for (const [dir, remoteUrl] of [
      [repoHttps, "https://alice:ghp_topsecret@github.com/acme/secret-https.git?token=abc#frag"],
      [repoToken, "https://ghp_onlytoken@github.com/acme/secret-token.git"],
      [repoSsh, "ssh://git:sshpass@github.com/acme/secret-ssh.git"],
      [repoScp, "git:scppass@github.com:acme/secret-scp.git"],
      [repoScpSpecial, "git:p@ss:word@github.com:acme/secret-scp-special.git"],
      [repoScpSpaceAt, "git:pw@github.com:acme/@scope/my repo.git"],
    ] as const) {
      await NodeFS.mkdir(NodePath.join(dir, ".git"), { recursive: true });
      await NodeFS.writeFile(
        NodePath.join(dir, ".git", "config"),
        `[remote "origin"]\n\turl = ${remoteUrl}\n`,
      );
    }

    const find = createProjectFinder();
    expect(find(repoHttps)?.remote).toBe("https://github.com/acme/secret-https.git");
    expect(find(repoToken)?.remote).toBe("https://github.com/acme/secret-token.git");
    expect(find(repoSsh)?.remote).toBe("ssh://git@github.com/acme/secret-ssh.git");
    expect(find(repoScp)?.remote).toBe("git@github.com:acme/secret-scp.git");
    expect(find(repoScpSpecial)?.remote).toBe("git@github.com:acme/secret-scp-special.git");
    expect(find(repoScpSpaceAt)?.remote).toBe("git@github.com:acme/@scope/my repo.git");
    expect(find(repoScpSpaceAt)?.key).not.toContain("pw");

    // Legacy on-disk scan cache entries with raw or URL-encoded credentials in remote/key are sanitized on decode.
    const legacyCache = encodeScanCache(
      new Map(),
      new Map([
        [
          NodePath.join(root, "deleted-repo"),
          {
            key: "git:git:leakedpw@github.com:acme/deleted-repo",
            name: "deleted-repo",
            root: NodePath.join(root, "deleted-repo"),
            remote: "https://bob:ghp_cached@github.com/acme/deleted-repo.git?x=1",
          },
        ],
        [
          NodePath.join(root, "deleted-encoded"),
          {
            key: "git:git/examplepass%40github.com%3aorg/repo",
            name: "repo",
            root: NodePath.join(root, "deleted-encoded"),
            remote: "git:examplepass@github.com:org/repo.git",
          },
        ],
      ]),
    );
    const decoded = decodeScanCache(legacyCache, new Map());
    const decodedProject = decoded.projects.get(NodePath.join(root, "deleted-repo"));
    expect(decodedProject?.remote).toBe("https://github.com/acme/deleted-repo.git");
    expect(decodedProject?.key).toBe("git:github.com/acme/deleted-repo");
    expect(decodedProject?.key).not.toContain("leakedpw");
    const decodedEncoded = decoded.projects.get(NodePath.join(root, "deleted-encoded"));
    expect(decodedEncoded?.remote).toBe("git@github.com:org/repo.git");
    expect(decodedEncoded?.key).toBe("git:github.com/org/repo");
    expect(decodedEncoded?.key).not.toContain("examplepass");
  });

  it("keeps rates loader working when cache mkdir fails and leaves no orphan tmp file on failed atomic write", async () => {
    const blocker = NodePath.join(root, "rates-blocker");
    await NodeFS.writeFile(blocker, "not-a-dir");
    const cachePath = NodePath.join(blocker, "nested", "rates.json");
    let nowMs = 1_000_000;
    let fetches = 0;
    const loader = createRatesLoader({
      cachePath,
      now: () => nowMs,
      fetchJson: async () => {
        fetches += 1;
        return {
          "gpt-5": {
            input_cost_per_token: 0.000001,
            output_cost_per_token: 0.000002,
          },
        };
      },
    });

    await expect(loader.ensure()).resolves.toBeUndefined();
    expect(loader.table().size).toBe(1);
    expect(fetches).toBe(1);

    // After filesystem recovery, later forced refreshes persist cleanly.
    await NodeFS.rm(blocker);
    nowMs += 60_001;
    await expect(loader.ensure(true)).resolves.toBeUndefined();
    expect(fetches).toBe(2);
    await expect(NodeFS.stat(cachePath)).resolves.toBeDefined();

    // Failed writeFileAtomically cleans up its temp file when rename fails.
    const targetDir = NodePath.join(root, "atomic-target-dir");
    await NodeFS.mkdir(targetDir, { recursive: true });
    await expect(writeFileAtomically(targetDir, "payload")).rejects.toThrow();
    const siblings = await NodeFS.readdir(root);
    expect(
      siblings.filter((name) => name.startsWith("atomic-target-dir.") && name.endsWith(".tmp")),
    ).toEqual([]);
  });

  it("caches Cursor by covered interval across alternating windows and retries errors after 30s", async () => {
    let nowMs = Date.parse("2026-11-26T12:00:00Z");
    let mode: "ok" | "fail" = "ok";
    let requestCount = 0;
    const token = `h.${Buffer.from(JSON.stringify({ sub: "u1" })).toString("base64url")}.s`;
    const fetchApi: FetchApi = async (url) => {
      requestCount += 1;
      if (mode === "fail") return new Response("boom", { status: 500 });
      const method = url.split("/").pop();
      if (method === "GetTeams") return Response.json({ teams: [] });
      if (method === "GetMe") return Response.json({ userId: 1 });
      return Response.json({
        usageEventsDisplay: [
          {
            timestamp: String(nowMs - 3600_000),
            model: "claude-opus-5-5",
            tokenUsage: { inputTokens: 100, outputTokens: 50, totalCents: 1 },
          },
        ],
        totalUsageEventsCount: 1,
      });
    };

    const scanner = createCursorScanner(fetchApi, () => nowMs);
    const env = { CURSOR_TOKEN: token };
    const currentSince = nowMs - 7 * 86_400_000;
    const earlierSince = nowMs - 14 * 86_400_000;

    // First current window -> 1 fetch (GetTeams + GetMe + personal events).
    await scanner(env, home, currentSince, false);
    const afterFirst = requestCount;
    expect(afterFirst).toBeGreaterThan(0);

    // Adjacent earlier window widens coveredSinceMs once.
    await scanner(env, home, earlierSince, false);
    const afterWidened = requestCount;
    expect(afterWidened).toBeGreaterThan(afterFirst);

    // Repeated alternating current/earlier calls stay served from cache.
    await scanner(env, home, currentSince, false);
    await scanner(env, home, earlierSince, false);
    await scanner(env, home, currentSince, false);
    await scanner(env, home, earlierSince, false);
    expect(requestCount).toBe(afterWidened);

    // Failures use 30s retry TTL rather than 5 minutes.
    mode = "fail";
    const errRes = await scanner(env, home, currentSince, true);
    expect(errRes[0]?.unreadPaths).toBe(1);
    const afterFail = requestCount;
    nowMs += 29_999;
    await scanner(env, home, currentSince, false);
    expect(requestCount).toBe(afterFail);
    mode = "ok";
    nowMs += 1;
    const recovered = await scanner(env, home, currentSince, false);
    expect(recovered[0]?.unreadPaths).toBe(0);
    expect(requestCount).toBeGreaterThan(afterFail);
  });

  it("aborts sibling Cursor scopes immediately when one scope fails", async () => {
    let personalSignal: AbortSignal | undefined;
    const token = `h.${Buffer.from(JSON.stringify({ sub: "u1" })).toString("base64url")}.s`;
    const fetchApi: FetchApi = async (url, init) => {
      const method = url.split("/").pop();
      if (method === "GetTeams") return Response.json({ teams: [{ id: 42 }] });
      if (method === "GetMe") return Response.json({ userId: 1 });
      const body = JSON.parse(String(init.body ?? "{}")) as { teamId?: number };
      if (body.teamId === 42) {
        return new Response("team error", { status: 500 });
      }
      personalSignal = init.signal ?? undefined;
      return await new Promise<Response>((_resolve, reject) => {
        init.signal?.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
      });
    };

    const result = await readCursorUsage(token, 1_000, 2_000, fetchApi);
    expect(result.status).toBe("failed");
    expect(personalSignal?.aborted).toBe(true);
  });

  it("reuses directory discovery for adjacent historical windows and skips unchanged agentDirectory rewrites", async () => {
    const projectDir = NodePath.join(home, ".claude", "projects", "proj-a");
    await write(NodePath.join(projectDir, "s1.jsonl"), [
      claudeTurn("m1", "2026-11-25T10:00:00Z", "s1", 100),
      claudeTurn("m2", "2026-11-18T10:00:00Z", "s1", 200),
    ]);

    const usage = service();
    // Live current window (until > now) walks and populates directory snapshot.
    const current = await usage.readSummary(input);
    expect(current.buckets.length).toBeGreaterThan(0);

    // Add a new file inside the historical range; within holdMs, adjacent historical window reuses
    // the cached directory snapshot without re-walking disk, until refresh=true forces rediscovery.
    await write(NodePath.join(projectDir, "s2.jsonl"), [
      claudeTurn("m3", "2026-11-18T11:00:00Z", "s2", 300),
    ]);
    const earlierInput: UsageSummaryInput = {
      since: "2026-11-13T00:00:00+08:00",
      until: "2026-11-20T00:00:00+08:00",
      resolution: "day",
      timeZone: "Asia/Shanghai",
    };
    const earlierCached = await usage.readSummary(earlierInput);
    expect(earlierCached.buckets[0]?.records).toBe(1);

    const earlierRefreshed = await usage.readSummary({ ...earlierInput, refresh: true });
    expect(earlierRefreshed.buckets[0]?.records).toBe(2);

    // Identical agentDirectory listings skip redundant disk writes (mtime stays pinned).
    const savedFile = NodePath.join(dataDir, "agents.json");
    let title = "Agent 1";
    const paseo: AgentDirectoryClient = {
      agents: {
        list: async () => ({
          entries: [
            {
              agent: {
                id: "a1",
                title,
                provider: "codex",
                cwd: "/repo",
                labels: {},
                persistence: { sessionId: "s1" },
              },
              project: { checkout: { mainRepoRoot: "/repo" }, workspaceName: "main" },
            },
          ],
          pageInfo: { nextCursor: null, hasMore: false },
        }),
      },
    };
    await loadAgentDirectory(paseo, savedFile);
    const pinnedTime = new Date("2026-01-01T00:00:00Z");
    await NodeFS.utimes(savedFile, pinnedTime, pinnedTime);
    await loadAgentDirectory(paseo, savedFile);
    expect((await NodeFS.stat(savedFile)).mtimeMs).toBe(pinnedTime.getTime());

    title = "Agent 1 renamed";
    await loadAgentDirectory(paseo, savedFile);
    expect((await NodeFS.stat(savedFile)).mtimeMs).toBeGreaterThan(pinnedTime.getTime());
    expect((await loadAgentDirectory(undefined, savedFile)).get("s1")?.title).toBe("Agent 1 renamed");
  });
});
