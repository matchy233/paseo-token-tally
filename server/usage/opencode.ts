// Ported from T3 Code (MIT, Copyright (c) 2026 T3 Tools Inc.)
// Source: packages/provider-opencode/src/server/usage.ts
// T3 keeps parsed database rows between scans; Paseo reads the window's rows each time and lets
// SQLite project the few fields it needs, so message bodies are never loaded.
import * as NodeFS from "node:fs/promises";
import * as NodePath from "node:path";

import { errorCode, isFile, pathList, statFile } from "../files.js";
import { asObject, finiteNumber, nonEmptyString, parseObject } from "../json.js";
import { readDatabase, rowsOf, type Database } from "../sqlite.js";
import { classifyToolCall, toolRecords, type ActivityRecord } from "./activity.js";
import { tokenCount, totalTokens, type DatedRecord, type UsageRecord } from "./records.js";
import type { ScannedFile } from "./transcriptScan.js";

// OpenCode provider IDs whose bare model IDs LiteLLM prices under its own prefix.
const LITELLM_PREFIXES = new Map([["opencode-go", "opencode_go"]]);
const OPENCODE_GATEWAYS = new Set(["opencode", "opencode-go"]);

type OpenCodeCompatible = "opencode" | "kilo";

export function parseOpenCodeMessage(
  source: string,
  fallback: { id?: string; sessionId?: string; timestampMs?: number } = {},
  provider: OpenCodeCompatible = "opencode",
): UsageRecord | null {
  const message = parseObject(source);
  if (message === null) return null;
  if (message["role"] !== undefined && message["role"] !== "assistant") return null;
  const usage = asObject(message["tokens"]);
  const cache = asObject(usage?.["cache"]);
  const reference = asObject(message["model"]);
  const model = [reference?.["id"], reference?.["modelID"], message["modelID"]].find(
    nonEmptyString,
  );
  const providerId = [reference?.["providerID"], message["providerID"]].find(nonEmptyString);
  const timestampMs = finiteNumber(asObject(message["time"])?.["created"] ?? fallback.timestampMs);
  if (typeof model !== "string" || timestampMs === null) return null;
  const reasoningTokens = tokenCount(usage?.["reasoning"]);
  const totals = {
    uncachedInputTokens: tokenCount(usage?.["input"]),
    cachedInputTokens: tokenCount(cache?.["read"]),
    cacheCreationTokens: tokenCount(cache?.["write"]),
    outputTokens: tokenCount(usage?.["output"]) + reasoningTokens,
    reasoningTokens,
  };
  if (totalTokens(totals) === 0) return null;
  const id = fallback.id || nonEmptyString(message["id"]);
  const cost = finiteNumber(message["cost"]);
  const prefix = LITELLM_PREFIXES.get(String(providerId));
  const free = OPENCODE_GATEWAYS.has(String(providerId)) && model.endsWith("-free");
  return {
    provider,
    timestampMs,
    model,
    rateModel: prefix !== undefined && !model.includes("/") ? `${prefix}/${model}` : undefined,
    sessionId: fallback.sessionId || (nonEmptyString(message["sessionID"]) ?? ""),
    totals,
    // OpenCode records zero for unknown rates and paid subscriptions alike, so only its own
    // gateways' free models report zero; shared pricing estimates every other zero.
    reportedCostUsd: cost !== null && (cost > 0 || (free && cost === 0)) ? cost : null,
    speed: "standard",
    dedupeKey: id ? `${provider}:${id}` : null,
  };
}

export interface OpenCodeRead {
  readonly files: readonly ScannedFile[];
  /** True when the root holds neither a database nor legacy message files. */
  readonly missing: boolean;
  readonly error: boolean;
}

const TABLES = ["message", "session_message", "session", "session_v2", "part"];
type Schema = ReadonlyMap<unknown, ReadonlySet<unknown>>;

/** The columns of each table read here. Versions differ, so none is assumed. */
function schemaOf(db: Database): Schema {
  const schema = new Map<unknown, Set<unknown>>();
  const columns = rowsOf(
    db,
    `SELECT tables.name AS "table", columns.name AS "column"
     FROM sqlite_master AS tables, pragma_table_info(tables.name) AS columns
     WHERE tables.type = 'table' AND tables.name IN (${TABLES.map((name) => `'${name}'`).join()})`,
  );
  for (const { table, column } of columns) {
    schema.set(table, (schema.get(table) ?? new Set()).add(column));
  }
  return schema;
}

type SessionOrigin = Pick<DatedRecord, "cwd" | "parentSessionId">;

/**
 * Where each session ran and what spawned it: `directory` and `parent_id` are what OpenCode 1
 * stores and T3's fixtures show, and a version 2 fork names its origin in `fork_session_id`.
 */
function sessionOrigins(db: Database, schema: Schema): Map<string, SessionOrigin> {
  const origins = new Map<string, SessionOrigin>();
  for (const table of ["session", "session_v2"]) {
    const columns = schema.get(table);
    if (!columns?.has("id")) continue;
    const present = (...names: string[]) => names.find((name) => columns.has(name)) ?? "NULL";
    const parent = present("parent_id", "fork_session_id");
    const sql = `SELECT id, ${present("directory")} AS cwd, ${parent} AS parent FROM ${table}`;
    for (const row of rowsOf(db, sql)) {
      const id = nonEmptyString(row["id"]);
      if (id === undefined || origins.has(id)) continue;
      const parentSessionId = nonEmptyString(row["parent"]);
      origins.set(id, { cwd: nonEmptyString(row["cwd"]), parentSessionId });
    }
  }
  return origins;
}

interface Fork {
  readonly parent: string;
  readonly lastCopiedSeq: number;
  readonly created: number;
}

/** Each fork copies its parent's messages through a boundary under new ids. */
function readForks(db: Database, schema: Schema): Map<string, Fork> {
  const forks = new Map<string, Fork>();
  if (!schema.get("session_message")?.has("seq") || !schema.get("session_v2")?.has("fork_boundary"))
    return forks;
  const resolved = rowsOf(
    db,
    `SELECT fork.id AS id, fork.fork_session_id AS parent, fork.time_created AS created,
         (SELECT MAX(copied.seq) FROM session_message AS copied
          WHERE copied.session_id = fork.fork_session_id
            AND CASE json_extract(fork.fork_boundary, '$.type')
              WHEN 'through' THEN copied.seq <= boundary.seq
              WHEN 'before' THEN copied.seq < boundary.seq
            END) AS "lastCopiedSeq"
       FROM session_v2 AS fork
       JOIN session_message AS boundary
         ON boundary.session_id = fork.fork_session_id
        AND boundary.id = json_extract(fork.fork_boundary, '$.messageID')
       WHERE fork.fork_session_id IS NOT NULL AND json_valid(fork.fork_boundary)`,
  );
  for (const { id, parent, lastCopiedSeq, created } of resolved) {
    if (typeof lastCopiedSeq !== "number" || typeof created !== "number") continue;
    forks.set(String(id), { parent: String(parent), lastCopiedSeq, created });
  }
  return forks;
}

/** Names the message a fork's copy was made from. */
function originalOf(
  forks: ReadonlyMap<string, Fork>,
  sessionId: string,
  seq: number,
  created: number,
): string {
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
}

function readToolParts(
  db: Database,
  schema: Schema,
  origins: ReadonlyMap<string, SessionOrigin>,
  sinceMs: number,
  provider: OpenCodeCompatible,
): ActivityRecord[] {
  const columns = schema.get("part");
  if (!columns?.has("data") || !columns.has("session_id")) return [];
  const dated = columns.has("time_created");
  const id = columns.has("id") ? "id" : "CAST(rowid AS TEXT)";
  const parts = rowsOf(
    db,
    `SELECT ${id} AS id, session_id, ${dated ? "time_created" : "NULL"} AS created, json_object(
         'tool', data ->> '$.tool',
         'callID', data ->> '$.callID',
         'status', data ->> '$.state.status',
         'start', data -> '$.state.time.start',
         'end', data -> '$.state.time.end',
         'name', data ->> '$.state.input.name',
         'skill', data ->> '$.state.input.skill',
         'filePath', COALESCE(data ->> '$.state.input.filePath', data ->> '$.state.input.file_path', data ->> '$.state.input.path'),
         'command', data ->> '$.state.input.command',
         'subagent_type', data ->> '$.state.input.subagent_type',
         'inputLen', COALESCE(length(CAST(data -> '$.state.input' AS TEXT)), 0),
         'outputLen', COALESCE(length(CAST(data -> '$.state.output' AS TEXT)), 0)
       ) AS data
       FROM part
       WHERE typeof(data) = 'text' AND json_valid(data) AND data ->> '$.type' = 'tool'
         ${dated ? "AND time_created >= ?" : ""}
       ORDER BY ${dated ? "time_created" : columns.has("id") ? "id" : "rowid"}`,
    ...(dated ? [sinceMs] : []),
  );
  return parts.flatMap((part) => {
    const call = parseObject(String(part["data"]));
    const start = finiteNumber(call?.["start"]);
    const end = finiteNumber(call?.["end"]);
    const timestampMs = start ?? finiteNumber(part["created"]);
    if (call === null || timestampMs === null || timestampMs < sinceMs) return [];
    const sessionId = nonEmptyString(part["session_id"]) ?? "";
    return toolRecords(
      { provider, timestampMs, sessionId, ...origins.get(sessionId) },
      nonEmptyString(call["callID"]) ?? nonEmptyString(part["id"]) ?? null,
      classifyToolCall(nonEmptyString(call["tool"]) ?? "", call),
      {
        errors: call["status"] === "error" ? 1 : 0,
        durationMs:
          start !== null && end !== null && end >= start ? Math.trunc(end - start) : undefined,
        estInputTokens: Math.ceil(tokenCount(call["inputLen"]) / 4) || undefined,
        estOutputTokens: Math.ceil(tokenCount(call["outputLen"]) / 4) || undefined,
      },
    );
  });
}

function readMessages(
  db: Database,
  sinceMs: number,
  provider: OpenCodeCompatible,
): Omit<ScannedFile, "path"> {
  db.exec("PRAGMA busy_timeout = 100");
  const schema = schemaOf(db);
  if (!schema.has("message") && !schema.has("session_message")) throw new Error("no messages");
  const forks = readForks(db, schema);
  const origins = sessionOrigins(db, schema);
  const originals = new Set<string>();
  const records: UsageRecord[] = [];
  for (const table of ["message", "session_message"]) {
    const columns = schema.get(table);
    if (columns === undefined) continue;
    const dated = columns.has("time_created");
    const seq = table === "session_message" && forks.size > 0 ? "seq" : "NULL";
    // OpenCode 2 records a compaction request's spend on its compaction message.
    const spends = table === "session_message" ? "type IN ('assistant', 'compaction') AND" : "";
    // Filter and project in SQLite: user diffs and assistant bodies can be hundreds of MB.
    const messages = rowsOf(
      db,
      `SELECT id, session_id, ${dated ? "time_created" : "NULL"} AS created, ${seq} AS seq,
         json_object(
           'tokens', data -> '$.tokens', 'cost', data -> '$.cost',
           'model', data -> '$.model', 'modelID', data -> '$.modelID',
           'providerID', data -> '$.providerID',
           'time', data -> '$.time', 'id', data -> '$.id', 'sessionID', data -> '$.sessionID'
         ) AS data
       FROM ${table}
       WHERE ${spends} ${dated ? "time_created >= ? AND" : ""}
         CASE WHEN typeof(data) = 'text' AND json_valid(data)
           THEN json_type(data, '$.role') IS NULL OR data ->> '$.role' = 'assistant' END
       ORDER BY rowid`,
      ...(dated ? [sinceMs] : []),
    );
    for (const { data, id, session_id, created, seq } of messages) {
      const fallback = {
        id: nonEmptyString(id),
        sessionId: nonEmptyString(session_id),
        timestampMs: finiteNumber(created) ?? undefined,
      };
      const record = parseOpenCodeMessage(String(data), fallback, provider);
      if (record === null) continue;
      if (typeof seq === "number") {
        const original = originalOf(forks, record.sessionId, seq, record.timestampMs);
        if (originals.has(original)) continue;
        originals.add(original);
      }
      records.push({ ...record, ...origins.get(record.sessionId) });
    }
  }
  try {
    const activities = readToolParts(db, schema, origins, sinceMs, provider);
    return activities.length > 0 ? { records, activities } : { records };
  } catch {
    // Optional tool activity extraction must never discard already-parsed token usage.
    return { records };
  }
}

/** Null when there is no such database. */
async function readStore(
  path: string,
  sinceMs: number,
  provider: OpenCodeCompatible,
): Promise<{ readonly file: ScannedFile; readonly failed: boolean } | null> {
  if (!(await isFile(path))) return null;
  try {
    const read = await readDatabase(path, (db) => readMessages(db, sinceMs, provider));
    return { file: { path, ...read }, failed: false };
  } catch {
    return { file: { path, records: [] }, failed: true };
  }
}

const DATABASE_NAME = /^opencode(?:-[a-zA-Z0-9_-]+)?\.db$/;
const MAIN_DATABASE = "opencode.db";

export async function readOpenCodeUsage(root: string, sinceMs: number): Promise<OpenCodeRead> {
  const files: ScannedFile[] = [];
  let found = false;
  let error = false;
  const otherwise =
    <T>(value: T) =>
    (cause: unknown): T => {
      error ||= errorCode(cause) !== "ENOENT";
      return value;
    };
  const seen = new Set<string>();
  const isNew = ({ dedupeKey }: UsageRecord) => {
    if (dedupeKey === null) return true;
    const known = seen.size;
    return seen.add(dedupeKey).size > known;
  };

  const names = await NodeFS.readdir(root).catch(otherwise<string[]>([]));
  const databases = names
    .filter((name) => DATABASE_NAME.test(name))
    .sort(
      (a, b) => Number(b === MAIN_DATABASE) - Number(a === MAIN_DATABASE) || a.localeCompare(b),
    );
  for (const name of databases) {
    const store = await readStore(NodePath.join(root, name), sinceMs, "opencode");
    if (store === null) continue;
    found = true;
    error ||= store.failed;
    files.push({ ...store.file, records: store.file.records.filter(isNew) });
  }

  // Legacy OpenCode kept one JSON file per message below storage/message.
  const folders = [NodePath.join(root, "storage", "message")];
  for (let folder = folders.pop(); folder !== undefined; folder = folders.pop()) {
    const entries = await NodeFS.readdir(folder, { withFileTypes: true }).catch(otherwise([]));
    for (const entry of entries) {
      const path = NodePath.join(folder, entry.name);
      if (entry.isDirectory()) folders.push(path);
      if (!entry.isFile() || !entry.name.endsWith(".json")) continue;
      found = true;
      const id = entry.name.slice(0, -".json".length);
      if (seen.has(`opencode:${id}`)) continue;
      // Messages cannot postdate file mtime; older files hold no in-window usage.
      const stat = await statFile(path).catch(() => null);
      if (stat !== null && stat.mtimeMs < sinceMs) continue;
      const source = await NodeFS.readFile(path, "utf8").catch(otherwise(""));
      const record = parseOpenCodeMessage(source, { id });
      if (record !== null && record.timestampMs >= sinceMs && isNew(record)) {
        files.push({ path, records: [record] });
      }
    }
  }
  return { files, missing: !found && !error, error };
}

/** Kilo Code (an OpenCode fork) keeps the same message schema in `kilo.db`. */
export async function readKiloUsage(root: string, sinceMs: number): Promise<OpenCodeRead> {
  const store = await readStore(NodePath.join(root, "kilo.db"), sinceMs, "kilo");
  if (store === null) return { files: [], missing: true, error: false };
  return { files: [store.file], missing: false, error: store.failed };
}

function dataRoots(
  { XDG_DATA_HOME: dataHome = "" }: NodeJS.ProcessEnv,
  home: string,
  configured: string | undefined,
  name: string,
): string[] {
  const shared = dataHome.trim();
  const base = NodePath.isAbsolute(shared) ? shared : NodePath.join(home, ".local", "share");
  const roots = pathList(configured);
  return [
    ...new Set(
      (roots.length > 0 ? roots : [NodePath.join(base, name)]).map((root) =>
        NodePath.resolve(root),
      ),
    ),
  ];
}

export const kiloRoots = (environment: NodeJS.ProcessEnv, home: string): string[] =>
  dataRoots(environment, home, environment["KILO_DATA_DIR"], "kilo");

export const opencodeRoots = (environment: NodeJS.ProcessEnv, home: string): string[] =>
  dataRoots(environment, home, environment["OPENCODE_DATA_DIR"], "opencode");
