// Ported from T3 Code (MIT, Copyright (c) 2026 T3 Tools Inc.)
// Source: packages/provider-opencode/src/server/usage.ts
// T3 keeps parsed database rows between scans; Paseo reads the window's rows each time and lets
// SQLite project the few fields it needs, so message bodies are never loaded.
import * as NodeFS from "node:fs/promises";
import * as NodePath from "node:path";

import { asObject, originFields, totalTokens, type UsageRecord } from "./records.js";

const tokens = (value: unknown): number =>
  typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.trunc(value) : 0;
const text = (value: unknown): string => (typeof value === "string" ? value : "");

// OpenCode provider IDs whose bare model IDs LiteLLM prices under its own prefix.
const LITELLM_PREFIXES = new Map([["opencode-go", "opencode_go"]]);
const OPENCODE_GATEWAYS = new Set(["opencode", "opencode-go"]);

type OpenCodeCompatible = "opencode" | "kilo";

export function parseOpenCodeMessage(
  source: string,
  fallback: { id?: string; sessionId?: string; timestampMs?: number } = {},
  provider: OpenCodeCompatible = "opencode",
): UsageRecord | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(source);
  } catch {
    return null;
  }
  const message = asObject(parsed) ?? {};
  if (message["role"] !== undefined && message["role"] !== "assistant") return null;
  const usage = asObject(message["tokens"]) ?? {};
  const cache = asObject(usage["cache"]) ?? {};
  const reference = asObject(message["model"]) ?? {};
  const model = text(reference["id"]) || text(reference["modelID"]) || text(message["modelID"]);
  const providerId = text(reference["providerID"]) || text(message["providerID"]);
  const timestampMs = asObject(message["time"])?.["created"] ?? fallback.timestampMs;
  if (!model || typeof timestampMs !== "number" || !Number.isFinite(timestampMs)) return null;
  const reasoningTokens = tokens(usage["reasoning"]);
  const totals = {
    uncachedInputTokens: tokens(usage["input"]),
    cachedInputTokens: tokens(cache["read"]),
    cacheCreationTokens: tokens(cache["write"]),
    outputTokens: tokens(usage["output"]) + reasoningTokens,
    reasoningTokens,
  };
  if (totalTokens(totals) === 0) return null;
  const id = fallback.id || text(message["id"]);
  const cost = message["cost"];
  const prefix = LITELLM_PREFIXES.get(providerId);
  const free = OPENCODE_GATEWAYS.has(providerId) && model.endsWith("-free");
  return {
    provider,
    timestampMs,
    model,
    ...(prefix !== undefined && !model.includes("/") ? { rateModel: `${prefix}/${model}` } : {}),
    sessionId: fallback.sessionId || text(message["sessionID"]),
    totals,
    // OpenCode records zero for unknown rates and paid subscriptions alike, so only its own
    // gateways' free models report zero; shared pricing estimates every other zero.
    reportedCostUsd:
      typeof cost === "number" && Number.isFinite(cost) && (cost > 0 || (free && cost === 0))
        ? cost
        : null,
    speed: "standard",
    dedupeKey: id ? `${provider}:${id}` : null,
  };
}

export interface OpenCodeFile {
  readonly path: string;
  readonly records: UsageRecord[];
}

export interface OpenCodeRead {
  readonly files: OpenCodeFile[];
  /** True when the root holds neither a database nor legacy message files. */
  readonly missing: boolean;
  readonly error: boolean;
}

type Sqlite = typeof import("node:sqlite");
type Row = Record<string, unknown>;

const isNotFound = (error: unknown) => (error as NodeJS.ErrnoException)?.code === "ENOENT";
const DATABASE_NAME = /^opencode(?:-[a-zA-Z0-9_-]+)?\.db$/;

type Database = InstanceType<Sqlite["DatabaseSync"]>;

const tableColumns = (db: Database, table: string): ReadonlySet<unknown> =>
  new Set((db.prepare(`PRAGMA table_info(${table})`).all() as Row[]).map((row) => row["name"]));

interface SessionOrigin {
  readonly cwd?: string;
  readonly parentSessionId?: string;
}

/**
 * Where each session ran and what spawned it. The columns are looked up rather than assumed:
 * `directory` and `parent_id` are what OpenCode 1 stores and T3's fixtures show, and a version 2
 * fork names its origin in `fork_session_id`. A table or column that is absent leaves it unknown.
 */
function sessionOrigins(db: Database, tables: ReadonlySet<string>): Map<string, SessionOrigin> {
  const origins = new Map<string, SessionOrigin>();
  for (const table of ["session", "session_v2"]) {
    const columns = tableColumns(db, table);
    if (!tables.has(table) || !columns.has("id")) continue;
    const parent = ["parent_id", "fork_session_id"].find((name) => columns.has(name)) ?? "NULL";
    const select = [
      "id",
      columns.has("directory") ? "directory" : "NULL AS directory",
      `${parent} AS parent`,
    ];
    for (const row of db.prepare(`SELECT ${select.join(", ")} FROM ${table}`).all() as Row[]) {
      const id = text(row["id"]);
      if (id === "" || origins.has(id)) continue;
      const cwd = text(row["directory"]) || undefined;
      origins.set(id, originFields(cwd, text(row["parent"]) || undefined));
    }
  }
  return origins;
}

/** Each fork copies its parent's messages through a boundary under new ids; name the original. */
function forkLineage(db: Database, tables: ReadonlySet<string>) {
  const forks = new Map<string, { parent: string; lastCopiedSeq: number; created: number }>();
  const columns = (table: string) => tableColumns(db, table);
  if (
    !tables.has("session_v2") ||
    !tables.has("session_message") ||
    !columns("session_message").has("seq") ||
    !columns("session_v2").has("fork_boundary")
  ) {
    return forks;
  }
  const resolved = db
    .prepare(
      `SELECT fork.id, fork.fork_session_id AS parent, fork.time_created AS created,
         (SELECT MAX(copied.seq) FROM session_message AS copied
          WHERE copied.session_id = fork.fork_session_id
            AND CASE json_extract(fork.fork_boundary, '$.type')
              WHEN 'through' THEN copied.seq <= boundary.seq
              WHEN 'before' THEN copied.seq < boundary.seq
            END) AS last_copied_seq
       FROM session_v2 AS fork
       JOIN session_message AS boundary
         ON boundary.session_id = fork.fork_session_id
        AND boundary.id = json_extract(fork.fork_boundary, '$.messageID')
       WHERE fork.fork_session_id IS NOT NULL AND json_valid(fork.fork_boundary)`,
    )
    .all() as Row[];
  for (const row of resolved) {
    if (typeof row["last_copied_seq"] !== "number" || typeof row["created"] !== "number") continue;
    forks.set(text(row["id"]), {
      parent: text(row["parent"]),
      lastCopiedSeq: row["last_copied_seq"],
      created: row["created"],
    });
  }
  return forks;
}

function readDatabase(
  sqlite: Sqlite,
  path: string,
  sinceMs: number,
  provider: OpenCodeCompatible = "opencode",
): UsageRecord[] {
  const db = new sqlite.DatabaseSync(path, { readOnly: true });
  try {
    db.exec("PRAGMA busy_timeout = 100");
    const tables = new Set(
      (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as Row[]).map(
        (row) => text(row["name"]),
      ),
    );
    if (!tables.has("message") && !tables.has("session_message")) throw new Error("no messages");
    const forks = forkLineage(db, tables);
    const origins = sessionOrigins(db, tables);
    const original = (sessionId: string, seq: number, created: number) => {
      const visited = new Set<string>();
      let session = sessionId;
      for (
        let fork = forks.get(session);
        fork !== undefined &&
        seq <= fork.lastCopiedSeq &&
        created < fork.created &&
        !visited.has(session);
        fork = forks.get(session)
      ) {
        visited.add(session);
        session = fork.parent;
      }
      return `${session}:${seq}`;
    };

    const records: UsageRecord[] = [];
    const originals = new Set<string>();
    for (const table of ["message", "session_message"] as const) {
      if (!tables.has(table)) continue;
      const columns = tableColumns(db, table);
      const timestamp = columns.has("time_created") ? "time_created" : "NULL";
      const seq =
        table === "session_message" && forks.size > 0 && columns.has("seq") ? "seq" : "NULL";
      // OpenCode 2 records a compaction request's spend on its compaction message.
      const predicates = table === "session_message" ? ["type IN ('assistant', 'compaction')"] : [];
      if (timestamp !== "NULL") predicates.push("time_created >= ?");
      // Filter and project in SQLite: user diffs and assistant bodies can be hundreds of MB.
      const validAssistant = `CASE WHEN typeof(data) = 'text' AND json_valid(data)
        THEN json_type(data, '$.role') IS NULL OR data ->> '$.role' = 'assistant' END`;
      const rows = db
        .prepare(
          `SELECT id, session_id, ${timestamp} AS created, ${seq} AS seq, json_object(
             'tokens', data -> '$.tokens', 'cost', data -> '$.cost',
             'model', data -> '$.model', 'modelID', data -> '$.modelID',
             'providerID', data -> '$.providerID',
             'time', data -> '$.time', 'id', data -> '$.id', 'sessionID', data -> '$.sessionID'
           ) AS data
           FROM ${table}
           WHERE ${[...predicates, validAssistant].join(" AND ")}
           ORDER BY rowid`,
        )
        .all(...(timestamp === "NULL" ? [] : [sinceMs])) as Row[];
      for (const row of rows) {
        const record = parseOpenCodeMessage(
          text(row["data"]),
          {
            id: text(row["id"]),
            sessionId: text(row["session_id"]),
            ...(typeof row["created"] === "number" ? { timestampMs: row["created"] } : {}),
          },
          provider,
        );
        if (record === null) continue;
        if (typeof row["seq"] === "number") {
          const copyOf = original(record.sessionId, row["seq"], record.timestampMs);
          if (originals.has(copyOf)) continue;
          originals.add(copyOf);
        }
        records.push({ ...record, ...origins.get(record.sessionId) });
      }
    }
    return records;
  } finally {
    db.close();
  }
}

/** Legacy OpenCode kept one JSON file per message below storage/message. */
async function readLegacyMessages(
  root: string,
  sinceMs: number,
  skip: (key: string) => boolean,
  state: { found: boolean; error: boolean },
): Promise<OpenCodeFile[]> {
  const files: OpenCodeFile[] = [];
  const pending = [NodePath.join(root, "storage", "message")];
  while (pending.length > 0) {
    const directory = pending.pop()!;
    const entries = await NodeFS.readdir(directory, { withFileTypes: true }).catch((error) => {
      if (!isNotFound(error)) state.error = true;
      return [];
    });
    for (const entry of entries) {
      const path = NodePath.join(directory, entry.name);
      if (entry.isDirectory()) pending.push(path);
      if (!entry.isFile() || !entry.name.endsWith(".json")) continue;
      state.found = true;
      const id = entry.name.slice(0, -5);
      // Messages cannot postdate file mtime; older files hold no in-window usage.
      const stat = await NodeFS.stat(path).catch(() => null);
      if (skip(`opencode:${id}`) || (stat !== null && stat.mtimeMs < sinceMs)) continue;
      const source = await NodeFS.readFile(path, "utf8").catch((error) => {
        if (!isNotFound(error)) state.error = true;
        return null;
      });
      const record = source === null ? null : parseOpenCodeMessage(source, { id });
      if (record !== null && record.timestampMs >= sinceMs) files.push({ path, records: [record] });
    }
  }
  return files;
}

export async function readOpenCodeUsage(root: string, sinceMs: number): Promise<OpenCodeRead> {
  const files: OpenCodeFile[] = [];
  const state = { found: false, error: false };
  const seen = new Set<string>();
  const sqlite = await import("node:sqlite").catch(() => null);
  const names = await NodeFS.readdir(root).catch((error) => {
    if (!isNotFound(error)) state.error = true;
    return [];
  });
  const databases = names
    .filter((name) => DATABASE_NAME.test(name))
    .sort((a, b) => (a === "opencode.db" ? -1 : b === "opencode.db" ? 1 : a.localeCompare(b)));
  for (const name of databases) {
    const path = NodePath.join(root, name);
    if (
      !(await NodeFS.stat(path).then(
        (stat) => stat.isFile(),
        () => false,
      ))
    )
      continue;
    state.found = true;
    const file: OpenCodeFile = { path, records: [] };
    files.push(file);
    try {
      if (sqlite === null) throw new Error("node:sqlite is unavailable");
      for (const record of readDatabase(sqlite, path, sinceMs)) {
        if (record.dedupeKey !== null) {
          if (seen.has(record.dedupeKey)) continue;
          seen.add(record.dedupeKey);
        }
        file.records.push(record);
      }
    } catch {
      state.error = true;
    }
  }
  files.push(
    ...(await readLegacyMessages(root, sinceMs, (key) => seen.has(key), state)).filter((file) =>
      file.records.every((record) => {
        if (record.dedupeKey === null) return true;
        if (seen.has(record.dedupeKey)) return false;
        seen.add(record.dedupeKey);
        return true;
      }),
    ),
  );
  return { files, missing: !state.found && !state.error, error: state.error };
}

/** Kilo Code (an OpenCode fork) keeps the same message schema in `kilo.db`. */
export async function readKiloUsage(root: string, sinceMs: number): Promise<OpenCodeRead> {
  const files: OpenCodeFile[] = [];
  let missing = true;
  let error = false;
  const path = NodePath.join(root, "kilo.db");
  if (
    await NodeFS.stat(path).then(
      (stat) => stat.isFile(),
      () => false,
    )
  ) {
    missing = false;
    const file: OpenCodeFile = { path, records: [] };
    files.push(file);
    try {
      const sqlite = await import("node:sqlite").catch(() => null);
      if (sqlite === null) throw new Error("node:sqlite is unavailable");
      file.records.push(...readDatabase(sqlite, path, sinceMs, "kilo"));
    } catch {
      error = true;
    }
  }
  return { files, missing, error };
}

export function kiloRoots(environment: NodeJS.ProcessEnv, home: string): string[] {
  const configured = environment["KILO_DATA_DIR"]
    ?.split(",")
    .map((value) => value.trim())
    .filter(Boolean);
  const dataHome = environment["XDG_DATA_HOME"]?.trim();
  const defaults = [
    NodePath.join(
      dataHome && NodePath.isAbsolute(dataHome) ? dataHome : NodePath.join(home, ".local", "share"),
      "kilo",
    ),
  ];
  return [
    ...new Set((configured?.length ? configured : defaults).map((root) => NodePath.resolve(root))),
  ];
}

export function opencodeRoots(environment: NodeJS.ProcessEnv, home: string): string[] {
  const configured = environment["OPENCODE_DATA_DIR"]
    ?.split(",")
    .map((value) => value.trim())
    .filter(Boolean);
  const dataHome = environment["XDG_DATA_HOME"]?.trim();
  const defaults = [
    NodePath.join(
      dataHome && NodePath.isAbsolute(dataHome) ? dataHome : NodePath.join(home, ".local", "share"),
      "opencode",
    ),
  ];
  return [
    ...new Set((configured?.length ? configured : defaults).map((root) => NodePath.resolve(root))),
  ];
}
