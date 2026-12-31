import * as NodeFS from "node:fs/promises";
import { join } from "node:path";
import { zstdCompressSync } from "node:zlib";
import { beforeEach, describe, expect, it, onTestFinished } from "vitest";
import type { UsageSummary, UsageSummaryInput } from "../../shared/contracts/usage.js";
import { paseoWith } from "../agentDirectory.fixtures.js";
import { cloneOf, type Files, jsonLines, tempFolder, writeFiles } from "../files.fixtures.js";
import { codexInstance, paseoWithProviders } from "../instanceHomes.fixtures.js";
import {
  neonStep,
  protoBytes,
  protoText,
  seedAntigravityDatabase,
} from "./antigravity.fixtures.js";
import { CURSOR_TOKEN, cursorApi, cursorEvents } from "./cursor.fixtures.js";
import { seedOpenCodeDatabase } from "./opencode.fixtures.js";
import { paseoWorktreeId } from "./projectResolver.js";
import { createUsageService, type UsageServiceOptions } from "./service.js";

const RATES = {
  "claude-opus-5-5": { input_cost_per_token: 5e-6, output_cost_per_token: 25e-6 },
  "gemini/gemini-4-neon": { input_cost_per_token: 2e-6, output_cost_per_token: 12e-6 },
  "gpt-6.2-sol": {
    input_cost_per_token: 1e-6,
    output_cost_per_token: 10e-6,
    cache_read_input_token_cost: 1e-7,
  },
};
const WEEK: UsageSummaryInput = {
  since: "2026-11-20T00:00:00+08:00",
  until: "2026-11-27T00:00:00+08:00",
  resolution: "day",
  timeZone: "Asia/Shanghai",
};
const HOURS: UsageSummaryInput = {
  since: "2026-11-20T00:00:00Z",
  until: "2026-11-21T00:00:00Z",
  resolution: "hour",
  timeZone: "UTC",
  sessionPresence: true,
};

let home: string;
let dataDir: string;
beforeEach(async () => {
  const root = await tempFolder({ "home/.keep": "" });
  home = join(root, "home");
  dataDir = join(root, "data");
});

function service(options: Partial<UsageServiceOptions> = {}) {
  const made = createUsageService({
    home,
    environment: {},
    dataDir,
    fetchJson: async () => RATES,
    now: () => Date.parse("2026-11-26T12:00:00Z"),
    ...options,
  });
  onTestFinished(() => made.flush());
  return made;
}

/** One that saves the agent directory and reads it back. */
const directoryService = () =>
  service({ agentDirectoryFile: join(dataDir, "agent-directory.json") });

const write = (files: Files) => writeFiles(home, files);

const claudeTurn = (
  id: string,
  timestamp: string,
  sessionId = "s1",
  { cwd, output = 1_000_000 }: { cwd?: string; output?: number } = {},
) => ({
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
  cwd,
});

const codexUsage = { input_tokens: 2_000_000, cached_input_tokens: 1_000_000, output_tokens: 0 };
const codexRollout = (id: string, timestamp: string, meta: object = {}) => [
  { type: "session_meta", timestamp, payload: { id, ...meta } },
  { type: "turn_context", timestamp, payload: { model: "gpt-6.2-sol" } },
  {
    type: "event_msg",
    timestamp,
    payload: {
      type: "token_count",
      info: { last_token_usage: codexUsage, total_token_usage: codexUsage },
    },
  },
];

const costs = ({ buckets }: UsageSummary) =>
  buckets.map((row) => [row.bucket, row.provider, row.records, row.costUsd]);
const recordsOf = ({ buckets }: UsageSummary, provider: string) =>
  buckets.find((row) => row.provider === provider)?.records;
const sessionsOf = ({ sources }: UsageSummary) =>
  Object.fromEntries(
    sources.flatMap(({ provider, sessions }) => (sessions ? [[provider, sessions]] : [])),
  );

describe("homes of accounts", () => {
  it("are all read, with a turn or session found in several counted once", async () => {
    const managed = join(home, "codex-managed");
    const custom = join(home, "claude-custom");
    const rollout = (id: string) => codexRollout(id, "2026-11-20T03:00:00Z");
    await write({
      ".claude/projects/p/a.jsonl": [
        claudeTurn("m1", "2026-11-20T01:00:00Z"),
        claudeTurn("m1", "2026-11-20T01:00:01Z"),
        claudeTurn("m2", "2026-11-21T01:00:00Z", "s2"),
      ],
      ".codex/sessions/2026/11/20/rollout-c1.jsonl": rollout("c1"),
      ".paseo/zerosub/state.json": {
        version: 1,
        accounts: [
          { family: "claude", home: join(home, "claude-zerosub") },
          { family: "codex", home: join(home, "codex-zerosub"), auth: "api" },
        ],
      },
      "claude-zerosub/projects/p/b.jsonl": [
        claudeTurn("m2", "2026-11-21T01:00:00Z", "s2"),
        claudeTurn("m3", "2026-11-21T02:00:00Z", "s3"),
      ],
      "codex-zerosub/sessions/rollout-c1.jsonl": rollout("c1"),
      "codex-zerosub/sessions/rollout-c4.jsonl": rollout("c4"),
      "claude-custom/projects/p/c.jsonl": [claudeTurn("m4", "2026-11-21T03:00:00Z", "s4")],
      "codex-managed/sessions/rollout-c2.jsonl": rollout("c2"),
      "codex-managed/archived_sessions/rollout-c3.jsonl": rollout("c3"),
    });

    const alone = await service().readSummary(WEEK);
    expect(costs(alone)).toEqual([
      ["2026-11-20", "claude", 1, 25],
      ["2026-11-20", "codex", 2, expect.closeTo(2.2)],
      ["2026-11-21", "claude", 2, 50],
    ]);
    expect(alone.buckets[1]).toMatchObject({ cacheSavingsUsd: expect.closeTo(1.8) });
    expect(alone.activityBuckets).toContainEqual(
      expect.objectContaining({ provider: "claude", name: "Bash", calls: 2 }),
    );
    expect(sessionsOf(alone)).toEqual({ claude: 3, codex: 2 });
    expect(alone.sessionPresence).toBeUndefined();

    const instanceSettings = { configDir: { mode: "custom", path: custom } };
    const providers = {
      "claude-work": { extends: "claude", instanceSettings },
      "codex-work": codexInstance({ codexHome: { mode: "managed" } }),
    };
    const withPaseo = await service().readSummary(WEEK, {
      ...paseoWith(),
      ...paseoWithProviders(providers, { "codex-work": managed }),
    });
    expect(costs(withPaseo)).toEqual([
      ["2026-11-20", "claude", 1, 25],
      ["2026-11-20", "codex", 4, expect.closeTo(4.4)],
      ["2026-11-21", "claude", 3, 75],
    ]);
    expect(sessionsOf(withPaseo)).toEqual({ claude: 4, codex: 4 });
  });
});

it("refuses a period that ends before it starts", async () => {
  const backwards = { ...WEEK, until: WEEK.since };
  await expect(service().readSummary(backwards)).rejects.toThrow("`until`");
});

it("reads every other agent where it keeps its sessions", async () => {
  const at = "2026-11-20T02:00:00Z";
  const ms = Date.parse(at);
  const openCode = (providerID: string) => ({
    role: "assistant",
    modelID: "glm-5",
    providerID,
    time: { created: ms },
    cost: 0.5,
    tokens: { input: 10, output: 5 },
  });
  const piTurn = (provider: string, model: string) => ({
    type: "message",
    id: "m1",
    timestamp: at,
    message: {
      role: "assistant",
      provider,
      model,
      usage: { input: 1000, output: 100, cost: { total: 0.25 } },
      content: [{ type: "toolCall", id: "call-1", name: "bash", arguments: { command: "ls" } }],
    },
  });
  await write({
    ".grok/sessions/proj/g1/updates.jsonl": [
      {
        params: {
          sessionId: "g1",
          _meta: { agentTimestampMs: ms },
          update: {
            sessionUpdate: "turn_completed",
            prompt_id: "p1",
            usage: { inputTokens: 100, outputTokens: 10, costUsdTicks: 10_000_000_000 },
          },
        },
      },
    ],
    ".pi/agent/sessions/--proj--/s.jsonl": [
      { type: "session", id: "pi-1", timestamp: at },
      piTurn("deepseek", "deepseek-v4-pro"),
    ],
    ".omp/agent/sessions/proj/s.jsonl": [
      { type: "session", id: "omp-1", timestamp: at, cwd: "/work" },
      piTurn("mistral-vibe", "deepseek-v4-1-flash-1017"),
    ],
    ".local/share/opencode/storage/message/s1/m1.json": openCode("zhipu"),
    ".copilot/session-state/cs1/events.jsonl": [
      {
        type: "session.start",
        timestamp: at,
        data: { sessionId: "cs1", context: { cwd: "/work" } },
      },
      {
        type: "session.usage_record",
        id: "evt-1",
        timestamp: at,
        data: { usage: { model: "gpt-6-luna", inputTokens: 1000, outputTokens: 100 } },
      },
    ],
  });
  const read = {
    type: "tool",
    tool: "read",
    callID: "k-call-1",
    state: { status: "completed", time: { start: ms, end: ms + 1000 }, input: {} },
  };
  seedOpenCodeDatabase(join(home, ".local/share/kilo/kilo.db"), {
    session: [["ks1", "/work", null]],
    message: [["km1", "ks1", ms, openCode("kilo")]],
    part: [["kp1", "ks1", ms, read]],
  });
  const summarize = (fetchApi: UsageServiceOptions["fetchApi"]) =>
    service({ environment: { CURSOR_TOKEN }, ...(fetchApi && { fetchApi }) }).readSummary(WEEK);

  const summary = await summarize(cursorApi(async () => cursorEvents(ms, "gpt-5.2-high", 250)));
  expect(summary.buckets.map((row) => [row.provider, row.model, row.costUsd]).sort()).toEqual([
    ["copilot", "gpt-6-luna", 0],
    ["cursor", "gpt-5.2-high", 2.5],
    ["grok", expect.any(String), 1],
    ["kilo", "glm-5", 0.5],
    ["omp", "mistral-vibe/deepseek-v4-1-flash-1017", 0.25],
    ["opencode", "glm-5", 0.5],
    ["pi", "deepseek/deepseek-v4-pro", 0.25],
  ]);
  expect(sessionsOf(summary)).toMatchObject({ copilot: 1, grok: 1, kilo: 1, omp: 1, pi: 1 });
  expect(summary.sources).toContainEqual(
    expect.objectContaining({ provider: "omp", status: "ok", scannedFiles: 1 }),
  );
  expect(summary.activityBuckets).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ provider: "omp", name: "bash", calls: 1 }),
      expect.objectContaining({ provider: "kilo", name: "read", calls: 1, durationMs: 1000 }),
    ]),
  );

  const signedOut = await summarize(async () => new Response("{}", { status: 401 }));
  expect(signedOut.sources).toContainEqual(
    expect.objectContaining({ provider: "cursor", status: "failed" }),
  );
});

describe("what a machine keeps between reads", () => {
  it("goes on where a transcript was left, and counts a replayed Copilot event once", async () => {
    const work = join(home, "work-proj");
    const event = (id: string, usageId: string, inputTokens: number, outputTokens: number) => ({
      type: "session.usage_record",
      id,
      timestamp: "2026-11-20T01:00:00Z",
      data: {
        usage: {
          model: "gpt-6-luna",
          inputTokens,
          outputTokens,
          accounting: { sourceSessionId: "cs1", usageId },
        },
      },
    });
    const events = ".copilot/session-state/cs1/events.jsonl";
    await write({
      "work-proj/.keep": "",
      [events]: [
        {
          type: "session.start",
          timestamp: "2026-11-20T00:30:00Z",
          data: { sessionId: "cs1", context: { cwd: work } },
        },
        event("evt-1", "u-1", 200, 50),
      ],
    });
    const usage = service();
    const copilot = { provider: "copilot", model: "gpt-6-luna", project: "dir:work-proj" };
    expect((await usage.readSummary(WEEK)).buckets).toMatchObject([{ ...copilot, records: 1 }]);
    // Only the first lines name the session's folder.
    const more = [event("evt-1-replay", "u-1", 200, 50), event("evt-2", "u-2", 400, 100)];
    await NodeFS.appendFile(join(home, events), jsonLines(more));
    const resumed = await usage.readSummary(WEEK);
    expect(resumed.buckets).toMatchObject([
      { ...copilot, records: 2, totals: { uncachedInputTokens: 600, outputTokens: 150 } },
    ]);
    expect(sessionsOf(resumed)).toEqual({ copilot: 1 });
  });

  it("holds the usage of deleted transcripts, and one copy of an archived or packed rollout", async () => {
    const file = join(home, ".claude/projects/p/a.jsonl");
    await write({ ".claude/projects/p/a.jsonl": [claudeTurn("m1", "2026-11-20T01:00:00Z")] });
    const usage = service();
    await usage.readSummary(WEEK);
    await NodeFS.appendFile(file, jsonLines([claudeTurn("m2", "2026-11-20T02:00:00Z")]));
    expect(recordsOf(await usage.readSummary(WEEK), "claude")).toBe(2);
    await usage.flush();
    await NodeFS.rm(file);
    expect(recordsOf(await service().readSummary(WEEK), "claude")).toBe(2);

    const rollout = codexRollout("c1", "2026-11-20T03:00:00Z");
    await write({
      ".codex/sessions/rollout.jsonl": rollout,
      ".codex/archived_sessions/rollout.jsonl": rollout,
    });
    expect(recordsOf(await service().readSummary(WEEK), "codex")).toBe(1);
    const plain = join(home, ".codex/sessions/rollout.jsonl");
    await NodeFS.writeFile(`${plain}.zst`, zstdCompressSync(Buffer.from(jsonLines(rollout))));
    await NodeFS.rm(plain);
    expect(recordsOf(await service().readSummary(WEEK), "codex")).toBe(1);
  });

  it("looks for new transcripts of an earlier period only when asked to refresh", async () => {
    await write({
      ".claude/projects/p/s1.jsonl": [
        claudeTurn("m1", "2026-11-25T10:00:00Z"),
        claudeTurn("m2", "2026-11-18T10:00:00Z"),
      ],
    });
    const usage = service();
    expect(recordsOf(await usage.readSummary(WEEK), "claude")).toBe(1);
    await write({
      ".claude/projects/p/s2.jsonl": [claudeTurn("m3", "2026-11-18T11:00:00Z", "s2")],
    });
    const before = { ...WEEK, since: "2026-11-13T00:00:00+08:00", until: WEEK.since };
    expect(recordsOf(await usage.readSummary(before), "claude")).toBe(1);
    const refreshed = await usage.readSummary({ ...before, refresh: true });
    expect(recordsOf(refreshed, "claude")).toBe(2);
  });
});

describe("Paseo agents", () => {
  it("are named from the saved directory where there is no Paseo", async () => {
    await write({
      ".claude/projects/p/a.jsonl": [
        claudeTurn("m1", "2026-11-20T01:00:00Z", "sess-agent"),
        claudeTurn("m2", "2026-11-20T02:00:00Z", "sess-plain"),
      ],
    });
    const plugin = directoryService();
    await plugin.readSummary(
      WEEK,
      paseoWith({ id: "ag-1", title: "Fix the widget", cwd: home, sessionId: "sess-agent" }),
    );
    await plugin.flush();
    const standalone = await directoryService().readSummary(WEEK);
    expect(standalone.agents?.["ag-1"]).toMatchObject({ title: "Fix the widget", sessions: 1 });
    expect(standalone.outsideSessions).toBe(1);
    expect((await service().readSummary(WEEK)).agents).toEqual({});
  });

  it("are saved again only when one of them changed", async () => {
    const file = join(dataDir, "agent-directory.json");
    const plugin = directoryService();
    const readWith = (title: string) =>
      plugin.readSummary(WEEK, paseoWith({ id: "ag-1", title, cwd: home, sessionId: "s1" }));
    await readWith("Fix the widget");
    await NodeFS.utimes(file, 1_000, 1_000);
    await readWith("Fix the widget");
    expect((await NodeFS.stat(file)).mtimeMs).toBe(1_000_000);
    await readWith("Ship the widget");
    expect(await NodeFS.readFile(file, "utf8")).toContain("Ship the widget");
  });

  it.each([
    ["a plain folder", {}],
    ["a repository", { ".git/config": cloneOf("https://github.com/example/home-dots.git") }],
  ])(
    "in home leave it out of the projects, and what is below apart, when home is %s",
    async (_, files) => {
      // Paths that differ in case are the same folder here.
      const ignoresCase = process.platform === "darwin" || process.platform === "win32";
      const homeCwd = ignoresCase ? home.toUpperCase() : home;
      const cwds = [homeCwd, "my-app", "parent-proj", "parent-proj/sub"];
      await write({
        ...files,
        "my-app/.keep": "",
        "parent-proj/sub/.keep": "",
        ".claude/projects/p/a.jsonl": cwds.map((cwd, i) =>
          claudeTurn(`m${i}`, "2026-11-20T01:00:00Z", `s${i}`, { cwd: join(i ? home : "", cwd) }),
        ),
      });
      const { projects, buckets } = await directoryService().readSummary(
        WEEK,
        paseoWith(
          { id: "ag-home", cwd: homeCwd, sessionId: "s0" },
          { id: "ag-parent", cwd: join(home, "parent-proj"), sessionId: "s2" },
        ),
      );
      expect(
        Object.values(projects!)
          .map(({ name, sessions }) => [name, sessions])
          .sort(),
      ).toEqual([
        ["my-app", 1],
        ["parent-proj", 2],
      ]);
      expect(buckets.map(({ agent, project }) => [agent, project])).toEqual(
        expect.arrayContaining([
          ["ag-home", null],
          [null, "dir:my-app"],
        ]),
      );
    },
  );

  const saved = (
    entries: Record<string, { id: string; cwd: string; projectRoot: string | null }>,
  ) =>
    writeFiles(dataDir, {
      "agent-directory.json": {
        version: 1,
        entries: Object.entries(entries).map(([sessionId, entry]) => [
          sessionId,
          { title: null, provider: "claude", ...entry },
        ]),
      },
    });

  it("without a project root leave the projects of other sessions alone", async () => {
    const parent = join(home, "parent-proj");
    const nested = join(parent, "sub");
    await write({
      "parent-proj/sub/.keep": "",
      ".claude/projects/p/a.jsonl": [
        claudeTurn("m1", "2026-11-20T01:00:00Z", "sess-entry", { cwd: parent }),
        claudeTurn("m2", "2026-11-20T02:00:00Z", "sess-nested", { cwd: nested }),
      ],
    });
    await saved({ "sess-entry": { id: "cli", cwd: parent, projectRoot: null } });
    const { agents, projects } = await directoryService().readSummary(WEEK);
    expect(agents?.["cli"]).toMatchObject({ project: "dir:parent-proj", sessions: 1 });
    expect(projects).toMatchObject({
      "dir:parent-proj": { sessions: 1 },
      "dir:sub": { sessions: 1 },
    });
  });

  it("keep a child session in the project of its parent", async () => {
    const parent = join(home, "parent-proj");
    const child = { forked_from_id: "parent", cwd: join(home, "elsewhere") };
    const [meta, ...turns] = codexRollout("child", "2026-11-20T02:01:00Z", child);
    await write({
      "parent-proj/.keep": "",
      "elsewhere/.keep": "",
      ".codex/sessions/2026/11/20/parent.jsonl": codexRollout("parent", "2026-11-20T01:00:00Z"),
      ".codex/sessions/2026/11/20/child.jsonl": [
        { ...meta, timestamp: "2026-11-20T02:00:00Z" },
        ...turns,
      ],
    });
    await saved({
      parent: { id: "agent", cwd: parent, projectRoot: parent },
      child: { id: "cli", cwd: parent, projectRoot: null },
    });
    const { agents, projects } = await directoryService().readSummary(WEEK);
    expect(agents?.["cli"]).toMatchObject({ project: "dir:parent-proj", childSessions: 0 });
    expect(projects).toMatchObject({ "dir:parent-proj": { sessions: 2 } });
  });
});

describe("projects", () => {
  it("of Antigravity conversations come from their agent, parent or folder, also a deleted one", async () => {
    const [repoA, repoB, worktree] = ["repo-a", "repo-b", "wt-b"].map((name) => join(home, name));
    await write({
      "repo-a/.git/config": cloneOf("https://github.com/org/repo-a.git"),
      "repo-b/.git/config": cloneOf("https://github.com/org/repo-b.git"),
      "repo-b/.git/worktrees/wt-b/commondir": "../..\n",
      "wt-b/.git": `gitdir: ${join(repoB!, ".git/worktrees/wt-b")}\n`,
      ".gemini/antigravity/conversations/.keep": "",
    });
    const at = Date.parse("2026-11-20T01:00:00Z");
    const uri = `file:///${worktree!.replaceAll("\\", "/").replace(/^\//, "")}`;
    const conversations: Record<string, number[][]> = {
      "conv-paseo": [],
      "conv-child": [[...protoText(5, "conv-paseo")]],
      "conv-standalone": [[...protoBytes(1, protoText(1, uri))]],
    };
    for (const [id, trajectory] of Object.entries(conversations)) {
      seedAntigravityDatabase(join(home, `.gemini/antigravity/conversations/${id}.db`), {
        steps: [[0, neonStep(`r-${id}`, at, 1_000_000)]],
        trajectory,
      });
    }
    // An agent of a plugin wraps the id of its conversation.
    const sessionId = `plugin:${JSON.stringify({ version: 1, data: { sessionId: "conv-paseo" } })}`;
    const paseo = paseoWith({ id: "ag-1", cwd: repoA!, mainRepoRoot: repoA!, sessionId });
    const read = async () => {
      const usage = service();
      const { projects, agents } = await usage.readSummary(WEEK, paseo);
      await usage.flush();
      expect(agents?.["ag-1"]).toMatchObject({ sessions: 2, childSessions: 1 });
      return Object.keys(projects!).sort();
    };
    const both = ["git:github.com/org/repo-a", "git:github.com/org/repo-b"];
    expect(await read()).toEqual(both);
    await NodeFS.rm(worktree!, { recursive: true });
    expect(await read()).toEqual(both);
  });

  it("of deleted Paseo worktrees are those they were made from, wherever Paseo keeps them", async () => {
    const [alpha, beta] = ["repos/alpha-app", "repos/beta-lib"].map((name) => join(home, name));
    const worktrees = join(home, "custom-worktrees");
    const cwds = [
      join(worktrees, paseoWorktreeId(alpha!), "feat-a"),
      join(home, ".paseo/worktrees", paseoWorktreeId(beta!), "feat-b"),
      join(home, ".paseo/workspaces/wks_a65b58b686ff2284"),
    ];
    await write({
      "repos/alpha-app/.git/config": cloneOf("https://github.com/acme/alpha-app.git"),
      "repos/beta-lib/.git/config": cloneOf("https://github.com/acme/beta-lib.git"),
      ".paseo/workspaces/wks_a65b58b686ff2284/.git/config": cloneOf(
        "https://github.com/acme/token-tally-hub.git",
      ),
      ".paseo/config.json": { worktrees: { root: worktrees } },
      ".paseo/projects/projects.json": JSON.stringify([
        { projectId: "p-a", rootPath: alpha, displayName: "alpha-app" },
        { projectId: "p-b", rootPath: beta, displayName: "beta-lib" },
      ]),
      ".claude/projects/p/wt.jsonl": cwds.map((cwd, i) =>
        claudeTurn(`m${i}`, "2026-11-20T01:00:00Z", `s${i}`, { cwd }),
      ),
    });
    const { projects } = await service().readSummary(HOURS);
    expect(projects).toMatchObject({
      "git:github.com/acme/alpha-app": { name: "alpha-app", sessions: 1 },
      "git:github.com/acme/beta-lib": { name: "beta-lib", sessions: 1 },
      "git:github.com/acme/token-tally-hub": { name: "token-tally-hub", sessions: 1 },
    });
  });
});

describe("sessions listed for a comparison of machines", () => {
  const listed = ({ sessionPresence }: UsageSummary) =>
    sessionPresence!
      .map((session) => [session.sessionId, session.buckets, session.tokens])
      .sort((left, right) => String(left[0]).localeCompare(String(right[0])));

  it("hold the tokens counted for them, with a copied turn in the first session only", async () => {
    await write({
      ".claude/projects/p/a.jsonl": [
        claudeTurn("m1", "2026-11-20T01:00:00Z"),
        claudeTurn("m2", "2026-11-20T03:30:00Z"),
        claudeTurn("m3", "2026-11-20T03:45:00Z"),
      ],
      ".claude/projects/p/fork.jsonl": [
        claudeTurn("m2", "2026-11-20T03:30:00Z", "s-fork"),
        claudeTurn("m4", "2026-11-20T05:00:00Z", "s-fork"),
      ],
      ".codex/sessions/2026/11/20/rollout.jsonl": codexRollout("c1", "2026-11-20T03:00:00Z"),
    });
    const summary = await service().readSummary(HOURS);
    expect(listed(summary)).toEqual([
      ["c1", ["2026-11-20T03"], [2_000_000]],
      ["s-fork", ["2026-11-20T05"], [1_000_000]],
      ["s1", ["2026-11-20T01", "2026-11-20T03"], [1_000_000, 2_000_000]],
    ]);
    const counted = summary.buckets.map(({ totals }) => totals.outputTokens);
    expect(counted.reduce((sum, tokens) => sum + tokens, 0)).toBe(4_000_000);
    const first = summary.sessionPresence!.find(({ sessionId }) => sessionId === "s1");
    expect(first).toMatchObject({
      attribution: { agent: null, inherited: false },
      firstAtMs: ["2026-11-20T01:00:00Z", "2026-11-20T03:30:00Z"].map(Date.parse),
    });
  });

  it("hold the fuller copy of a turn when a fork has it", async () => {
    const at = "2026-11-20T01:00:00Z";
    await write({
      ".claude/projects/p/a.jsonl": [claudeTurn("m1", at, "s1", { output: 400 })],
      ".claude/projects/p/fork.jsonl": [claudeTurn("m1", at, "s-fork", { output: 1_000 })],
    });
    const summary = await service().readSummary(HOURS);
    expect(summary.buckets).toMatchObject([{ totals: { outputTokens: 1_000 } }]);
    expect(listed(summary)).toEqual([["s1", ["2026-11-20T01"], [1_000]]]);
  });

  it("list tool calls apart in an hour before the first tokens", async () => {
    const [meta, turn, tokens] = codexRollout("c1", "2026-11-20T01:58:00Z");
    const item = (timestamp: string, payload: object) => ({
      type: "response_item",
      timestamp,
      payload: { call_id: "call-1", ...payload },
    });
    await write({
      ".codex/sessions/2026/11/20/rollout.jsonl": [
        meta,
        turn,
        item("2026-11-20T01:59:00Z", { type: "function_call", name: "shell", arguments: "{}" }),
        item("2026-11-20T01:59:30Z", { type: "function_call_output", output: "12345678" }),
        { ...tokens, timestamp: "2026-11-20T02:01:00Z" },
      ],
    });
    const summary = await service().readSummary(HOURS);
    expect(summary.activityBuckets).toMatchObject([{ bucket: "2026-11-20T01", calls: 1 }]);
    expect(listed(summary)).toEqual([["c1", ["2026-11-20T02"], [2_000_000]]]);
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
});
