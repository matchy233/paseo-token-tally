import * as NodeFS from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  kiloRoots,
  opencodeRoots,
  parseOpenCodeMessage,
  readKiloUsage,
  readOpenCodeUsage,
} from "./opencode.js";

const sqlite = await import("node:sqlite").catch(() => null);

const assistant = (over: object = {}) =>
  JSON.stringify({
    role: "assistant",
    modelID: "glm-5",
    providerID: "zhipu",
    time: { created: 1_795_000_000_000 },
    cost: 0.25,
    tokens: { input: 100, output: 20, reasoning: 5, cache: { read: 30, write: 10 } },
    ...over,
  });

describe("parseOpenCodeMessage", () => {
  it("reads an assistant message, counting reasoning inside the output", () => {
    expect(parseOpenCodeMessage(assistant(), { id: "m1", sessionId: "s1" })).toEqual({
      provider: "opencode",
      timestampMs: 1_795_000_000_000,
      model: "glm-5",
      sessionId: "s1",
      totals: {
        uncachedInputTokens: 100,
        cachedInputTokens: 30,
        cacheCreationTokens: 10,
        outputTokens: 25,
        reasoningTokens: 5,
      },
      reportedCostUsd: 0.25,
      speed: "standard",
      dedupeKey: "opencode:m1",
    });
  });

  it("trusts a zero cost only for the free models of OpenCode's own gateways", () => {
    const zero = { cost: 0 };
    expect(parseOpenCodeMessage(assistant(zero))?.reportedCostUsd).toBeNull();
    expect(
      parseOpenCodeMessage(assistant({ ...zero, providerID: "opencode", modelID: "big-free" }))
        ?.reportedCostUsd,
    ).toBe(0);
  });

  it("prices OpenCode Go models under LiteLLM's prefix", () => {
    expect(
      parseOpenCodeMessage(assistant({ providerID: "opencode-go", modelID: "glm-5" })),
    ).toMatchObject({ model: "glm-5", rateModel: "opencode_go/glm-5" });
  });

  it("skips user messages, unreadable JSON and messages with no tokens", () => {
    expect(parseOpenCodeMessage(assistant({ role: "user" }))).toBeNull();
    expect(parseOpenCodeMessage("{")).toBeNull();
    expect(parseOpenCodeMessage(assistant({ tokens: {} }))).toBeNull();
  });

  it("attributes Kilo Code's OpenCode-schema messages to Kilo", () => {
    expect(parseOpenCodeMessage(assistant(), { id: "m1", sessionId: "s1" }, "kilo")).toMatchObject({
      provider: "kilo",
      model: "glm-5",
      dedupeKey: "kilo:m1",
    });
  });
});

describe("readOpenCodeUsage", () => {
  let root: string;
  beforeEach(async () => {
    root = await NodeFS.mkdtemp(NodePath.join(NodeOS.tmpdir(), "opencode-usage-"));
  });
  afterEach(() => NodeFS.rm(root, { recursive: true, force: true }));

  it("reports a directory with no history as missing", async () => {
    expect(await readOpenCodeUsage(root, 0)).toEqual({ files: [], missing: true, error: false });
  });

  it("reads legacy message files and skips those older than the window", async () => {
    const dir = NodePath.join(root, "storage", "message", "ses_1");
    await NodeFS.mkdir(dir, { recursive: true });
    await NodeFS.writeFile(NodePath.join(dir, "msg_new.json"), assistant());
    await NodeFS.writeFile(NodePath.join(dir, "msg_old.json"), assistant());
    const old = new Date(1_000_000);
    await NodeFS.utimes(NodePath.join(dir, "msg_old.json"), old, old);

    const read = await readOpenCodeUsage(root, 1_794_000_000_000);

    expect(read.missing).toBe(false);
    expect(read.files.map((file) => NodePath.basename(file.path))).toEqual(["msg_new.json"]);
    expect(read.files[0]?.records[0]).toMatchObject({ dedupeKey: "opencode:msg_new" });
  });

  it.skipIf(sqlite === null)(
    "reads the database, ignoring user messages, and counts a message copied to a legacy file once",
    async () => {
      const path = NodePath.join(root, "opencode.db");
      const db = new sqlite!.DatabaseSync(path);
      db.exec("CREATE TABLE message (id TEXT, session_id TEXT, time_created INTEGER, data TEXT)");
      const insert = db.prepare("INSERT INTO message VALUES (?, ?, ?, ?)");
      insert.run("m1", "s1", 1_795_000_000_000, assistant());
      insert.run("m2", "s1", 1_795_000_000_001, assistant({ role: "user" }));
      insert.run("m3", "s1", 1_700_000_000_000, assistant());
      db.close();
      const legacy = NodePath.join(root, "storage", "message", "s1");
      await NodeFS.mkdir(legacy, { recursive: true });
      await NodeFS.writeFile(NodePath.join(legacy, "m1.json"), assistant());

      const read = await readOpenCodeUsage(root, 1_794_000_000_000);

      expect(read.error).toBe(false);
      expect(read.files.flatMap((file) => file.records.map((record) => record.dedupeKey))).toEqual([
        "opencode:m1",
      ]);
      expect(read.files[0]?.path).toBe(path);
    },
  );

  it("reports a database it cannot read", async () => {
    await NodeFS.writeFile(NodePath.join(root, "opencode.db"), "not a database");
    expect(await readOpenCodeUsage(root, 0)).toMatchObject({ missing: false, error: true });
  });
});

describe("opencodeRoots", () => {
  it("honours OPENCODE_DATA_DIR, then XDG_DATA_HOME, then ~/.local/share", () => {
    expect(opencodeRoots({ OPENCODE_DATA_DIR: "/a, /b" }, "/h")).toEqual([
      expect.stringMatching(/[\\/]a$/),
      expect.stringMatching(/[\\/]b$/),
    ]);
    expect(opencodeRoots({}, "/h")).toEqual([
      expect.stringMatching(/[\\/]h[\\/]\.local[\\/]share[\\/]opencode$/),
    ]);
  });
});

describe("Kilo Code usage", () => {
  let root: string;
  beforeEach(async () => {
    root = await NodeFS.mkdtemp(NodePath.join(NodeOS.tmpdir(), "kilo-usage-"));
  });
  afterEach(() => NodeFS.rm(root, { recursive: true, force: true }));

  it("reports a directory without kilo.db as missing", async () => {
    expect(await readKiloUsage(root, 0)).toEqual({ files: [], missing: true, error: false });
  });

  it.skipIf(sqlite === null)("reads assistant usage from kilo.db", async () => {
    const path = NodePath.join(root, "kilo.db");
    const db = new sqlite!.DatabaseSync(path);
    db.exec(
      "CREATE TABLE message (id TEXT, session_id TEXT, time_created INTEGER, data TEXT);" +
        "CREATE TABLE session (id TEXT, directory TEXT, parent_id TEXT);",
    );
    db.prepare("INSERT INTO session VALUES (?, ?, ?)").run("s1", "/work", null);
    const insert = db.prepare("INSERT INTO message VALUES (?, ?, ?, ?)");
    insert.run("m1", "s1", 1_795_000_000_000, assistant({ role: "assistant", tokens: { input: 100, output: 20, cache: { read: 30, write: 10 } } }));
    insert.run("m2", "s1", 1_795_000_000_001, assistant({ role: "user" }));
    db.close();

    const read = await readKiloUsage(root, 0);

    expect(read).toMatchObject({ missing: false, error: false });
    expect(read.files[0]?.records).toMatchObject([
      { provider: "kilo", model: "glm-5", sessionId: "s1", cwd: "/work", dedupeKey: "kilo:m1" },
    ]);
  });

  it.skipIf(sqlite === null)("reads Kilo Code tool activity from the part table", async () => {
    const path = NodePath.join(root, "kilo.db");
    const db = new sqlite!.DatabaseSync(path);
    db.exec(
      "CREATE TABLE message (id TEXT, session_id TEXT, time_created INTEGER, data TEXT);" +
        "CREATE TABLE session (id TEXT, directory TEXT, parent_id TEXT);" +
        "CREATE TABLE part (id TEXT, session_id TEXT, time_created INTEGER, data TEXT);",
    );
    db.prepare("INSERT INTO session VALUES (?, ?, ?)").run("ks1", "/work/kilo", null);
    db.prepare("INSERT INTO part VALUES (?, ?, ?, ?)").run(
      "kp1",
      "ks1",
      1_795_000_000_100,
      JSON.stringify({
        type: "tool",
        tool: "bash",
        callID: "kc1",
        state: {
          status: "error",
          time: { start: 1_795_000_000_100, end: 1_795_000_000_350 },
          input: { command: "npm test" },
          output: "failed",
        },
      }),
    );
    db.close();

    const read = await readKiloUsage(root, 1_794_000_000_000);

    expect(read).toMatchObject({ missing: false, error: false });
    expect(read.files[0]?.activities).toMatchObject([
      {
        provider: "kilo",
        sessionId: "ks1",
        cwd: "/work/kilo",
        kind: "tool",
        name: "bash",
        calls: 1,
        errors: 1,
        durationMs: 250,
      },
    ]);
  });

  it("honours KILO_DATA_DIR, then XDG_DATA_HOME, then ~/.local/share", () => {
    expect(kiloRoots({ KILO_DATA_DIR: "/a, /b" }, "/h")).toEqual([
      expect.stringMatching(/[\\/]a$/),
      expect.stringMatching(/[\\/]b$/),
    ]);
    expect(kiloRoots({}, "/h")).toEqual([
      expect.stringMatching(/[\\/]h[\\/]\.local[\\/]share[\\/]kilo$/),
    ]);
  });
});
