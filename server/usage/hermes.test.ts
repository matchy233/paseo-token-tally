import * as NodeFS from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { hermesDirectory, readHermesUsage } from "./hermes.js";

const sqlite = await import("node:sqlite").catch(() => null);

describe("Hermes usage", () => {
  let root: string;
  let home: string;
  beforeEach(async () => {
    root = await NodeFS.mkdtemp(NodePath.join(NodeOS.tmpdir(), "hermes-usage-"));
    home = NodePath.join(root, "home");
    await NodeFS.mkdir(home, { recursive: true });
  });
  afterEach(() => NodeFS.rm(root, { recursive: true, force: true }));

  it("reports a missing state.db as missing", async () => {
    expect(await readHermesUsage({}, home, 0)).toEqual({ files: [], missing: true, error: false });
  });

  it.skipIf(sqlite === null)("reads per-session/model totals and origin", async () => {
    const dir = NodePath.join(home, ".hermes");
    await NodeFS.mkdir(dir, { recursive: true });
    const db = new sqlite!.DatabaseSync(NodePath.join(dir, "state.db"));
    db.exec(`
      CREATE TABLE sessions (id TEXT, cwd TEXT, parent_session_id TEXT);
      CREATE TABLE session_model_usage (
        session_id TEXT, model TEXT, billing_provider TEXT, task TEXT,
        input_tokens INTEGER, output_tokens INTEGER, cache_read_tokens INTEGER,
        cache_write_tokens INTEGER, reasoning_tokens INTEGER,
        estimated_cost_usd REAL, actual_cost_usd REAL, first_seen REAL, last_seen REAL
      );
    `);
    db.prepare("INSERT INTO sessions VALUES (?, ?, ?)").run("hs1", "/work", "parent-1");
    db.prepare("INSERT INTO session_model_usage VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)").run(
      "hs1",
      "anthropic/claude-opus-4.6",
      "anthropic",
      "",
      100,
      20,
      30,
      10,
      5,
      0.25,
      0.5,
      1_795_000_000,
      1_795_000_010,
    );
    db.close();

    const read = await readHermesUsage({}, home, 0);

    expect(read).toMatchObject({ missing: false, error: false });
    expect(read.files[0]?.records).toEqual([
      {
        provider: "hermes",
        timestampMs: 1_795_000_010_000,
        model: "anthropic/claude-opus-4.6",
        sessionId: "hs1",
        cwd: "/work",
        parentSessionId: "parent-1",
        totals: {
          uncachedInputTokens: 100,
          cachedInputTokens: 30,
          cacheCreationTokens: 10,
          outputTokens: 20,
          reasoningTokens: 5,
        },
        reportedCostUsd: 0.5,
        speed: "standard",
        dedupeKey: JSON.stringify([
          "hermes",
          "hs1",
          "anthropic/claude-opus-4.6",
          "anthropic",
          "",
          1_795_000_000,
          1_795_000_010,
        ]),
      },
    ]);
  });

  it("honours HERMES_HOME", () => {
    expect(hermesDirectory({ HERMES_HOME: "/custom" }, "/home/u")).toBe(
      NodePath.resolve("/custom"),
    );
    expect(hermesDirectory({}, "/home/u")).toBe(NodePath.join("/home/u", ".hermes"));
  });
});
