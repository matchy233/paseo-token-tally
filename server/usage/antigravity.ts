// Ported from T3 Code (MIT, Copyright (c) 2026 T3 Tools Inc.)
// Sources: apps/server/src/provider/Drivers/antigravityUsageReader.ts and AntigravityUsage.ts.
// Antigravity keeps each conversation in a SQLite database whose rows hold protobuf metadata.
import type { Stats } from "node:fs";
import * as NodeFS from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

import type { TokenTotals } from "../../shared/contracts/usage.js";
import { errorCode, exists, mapLimit, pathList, realPath, statFile } from "../files.js";
import { nonEmptyString, type Fields } from "../json.js";
import { rowsOf, withDatabase, type Database, type Sqlite } from "../sqlite.js";
import { tokenTotals, totalTokens, type UsageRecord } from "./records.js";

const STAT_CONCURRENCY = 32;

/** A decoded protobuf message: every value of each field number. */
type Message = ReadonlyMap<number, ReadonlyArray<number | Uint8Array>>;

const FIXED_LENGTHS: Record<number, number> = { 1: 8, 5: 4 };

/** Skips fixed-width fields. A varint above 2^53 is not exact, and no field read here holds one. */
function decode(bytes: unknown): Message {
  if (!(bytes instanceof Uint8Array)) throw new Error("Protobuf message is not a blob");
  const message = new Map<number, Array<number | Uint8Array>>();
  let offset = 0;
  const varint = (): number => {
    let value = 0;
    for (let index = 0; index < 10; index++) {
      const byte = bytes[offset++];
      if (byte === undefined || (index === 9 && byte > 1)) break;
      value += (byte & 127) * 128 ** index;
      if (byte < 128) return value;
    }
    throw new Error("Invalid protobuf varint");
  };
  const take = (length: number): Uint8Array => {
    if (length > bytes.length - offset) throw new Error("Truncated protobuf field");
    offset += length;
    return bytes.subarray(offset - length, offset);
  };
  while (offset < bytes.length) {
    const tag = varint();
    if (tag < 8 || !Number.isSafeInteger(tag)) throw new Error("Invalid protobuf field");
    const wire = tag % 8;
    const fixedLength = FIXED_LENGTHS[wire];
    if (fixedLength !== undefined) {
      take(fixedLength);
      continue;
    }
    if (wire !== 0 && wire !== 2) throw new Error("Unsupported protobuf wire type");
    const value = wire === 0 ? varint() : take(varint());
    const number = Math.floor(tag / 8);
    const values = message.get(number);
    if (values === undefined) message.set(number, [value]);
    else values.push(value);
  }
  return message;
}

const UTF8 = new TextDecoder("utf-8", { fatal: true });

const numberAt = (message: Message, key: number): number => {
  const value = message.get(key)?.[0];
  return typeof value === "number" && Number.isSafeInteger(value) ? value : 0;
};
const bytesAt = (message: Message, key: number): Uint8Array | undefined => {
  const value = message.get(key)?.[0];
  return typeof value === "number" ? undefined : value;
};
const nested = (message: Message, key: number): Message =>
  decode(bytesAt(message, key) ?? new Uint8Array());
const textAt = (message: Message, key: number): string =>
  UTF8.decode(bytesAt(message, key) ?? new Uint8Array()).trim();
const timestampOf = (message: Message): number | null => {
  const seconds = numberAt(message, 1);
  return seconds > 0 ? seconds * 1000 + Math.floor(numberAt(message, 2) / 1_000_000) : null;
};

// Offline fallback for records without names. New names are learned from the scanned metadata.
// Cross-checked against ccusage's Antigravity parser and mrexodia/agent-cost-dashboard.
const MODEL_IDS = new Map(
  Object.entries({
    "gemini-2.5-pro": [246],
    "gemini-2.5-flash": [312],
    "gemini-2.5-flash-thinking": [313, 329],
    "gemini-2.5-flash-lite": [330],
    "claude-sonnet-4": [281, 282],
    "claude-opus-4": [290, 291],
    "claude-sonnet-4-5": [333, 334],
    "claude-haiku-4-5": [340, 341],
    "gpt-oss-120b-medium": [342],
    "claude-opus-4-6": [1026],
    "claude-sonnet-4-6": [1035],
    "gemini-3.1-pro": [1016, 1036, 1037],
    "gemini-3-flash-preview": [1018, 1084, 1047],
    "gemini-3.5-flash-medium": [1020],
    "gemini-3.1-flash-image": [1021],
    "gemini-3.1-flash-lite": [1050],
    "gemini-3.6-flash-high": [1071],
    "gemini-3.6-flash-medium": [1072],
    "gemini-3.6-flash-low": [1073],
    "gemini-3.5-flash-high": [1132, 1133],
    "gemini-3.5-flash-extra-low": [1187],
    "gemini-3.6-flash": [1196, 1266],
    "gemini-3.7-flash-high": [1298],
    "gemini-3.7-flash-medium": [1299],
    "gemini-3.7-flash-low": [1300],
    "gemini-3.7-flash-tiered": [1301],
    "gemini-3.8-flash-high": [1318],
    "gemini-3.8-flash-medium": [1319],
    "gemini-3.8-flash-low": [1320],
    "gemini-3.8-flash-tiered": [1322],
    "claude-opus-5-5": [1402],
    "gemini-4-argon": [1417, 1418, 1419],
    "gemini-4-carbon": [1427, 1437],
    "gemini-4-hydrogen": [1525, 1526, 1527],
    "gemini-4-neon": [1532, 1533],
    "gemini-pro-orchestrator-neon": [1537],
    "gemini-pro-orchestrator": [1667],
    "gemini-4-hydrogen-orchestrator": [1669],
  }).flatMap(([model, ids]) => ids.map((id) => [id, model] as const)),
);

const RATE_MODEL_OVERRIDES: Record<string, string> = {
  "gemini-3.7-flash-safety-le": "gemini-3.7-flash",
  "gemini-pro-orchestrator-neon": "gemini-4-neon",
  "gemini-pro-orchestrator-g1-pro": "gemini-4-argon",
  "gemini-pro-orchestrator": "gemini-4-carbon",
};

const UNNAMED_FLASH = /^gemini-3-flash-(?:agent(?:-[ab])?|[ab])$/;

// Effort and routing variants share the base model's price.
export function antigravityRateModel(model: string): string {
  if (UNNAMED_FLASH.test(model)) return "gemini-3.5-flash";
  const override = RATE_MODEL_OVERRIDES[model];
  if (override !== undefined) return override;
  const base = model.replace(
    /-(?:extra-low|low|medium|high|tiered|control|thinking|agent|orchestrator|trial|n|r)$/,
    "",
  );
  return base === "gemini-3-flash" ? "gemini-3-flash-preview" : base;
}

function modelName(name: string): string {
  if (!name) return "";
  const normalized = name
    .toLowerCase()
    .replace(/\s*\(([^)]*)\)\s*$/, "-$1")
    .replace(/\s+/g, "-");
  if (!normalized.startsWith("claude-")) return normalized;
  return normalized
    .replace(/^claude-(\d+(?:\.\d+)?)-(sonnet|opus|haiku)/, "claude-$2-$1")
    .replaceAll(".", "-");
}

const isConcreteModel = (model: string): boolean =>
  /^(?:gemini-\d|claude-(?:sonnet|opus|haiku)-\d|gpt-)/.test(model) && !UNNAMED_FLASH.test(model);

/** Null marks an id seen with names that price differently. */
function rememberModel(models: Map<number, string | null>, id: number, model: string | null) {
  const previous = models.get(id);
  if (previous === undefined) models.set(id, model);
  else if (
    previous !== model &&
    (previous === null ||
      model === null ||
      antigravityRateModel(previous) !== antigravityRateModel(model))
  ) {
    models.set(id, null);
  }
}

interface Usage {
  /** Zero when unstated. */
  readonly modelId: number;
  readonly totals: TokenTotals;
  readonly keys: readonly string[];
}

/** Holds no part of `bytes`, which would keep the row's whole blob alive. */
function readUsage(bytes: Uint8Array): Usage {
  const usage = decode(bytes);
  const outputTokens = Math.max(numberAt(usage, 3), numberAt(usage, 9) + numberAt(usage, 10));
  const totals = {
    uncachedInputTokens: numberAt(usage, 2),
    cachedInputTokens: numberAt(usage, 5),
    cacheCreationTokens: numberAt(usage, 4),
    outputTokens,
    reasoningTokens: Math.min(outputTokens, numberAt(usage, 9)),
  };
  const ids = totalTokens(totals) === 0 ? [] : [11, 12, 7].map((key) => [key, textAt(usage, key)]);
  return {
    modelId: numberAt(usage, 1),
    totals,
    keys: ids.flatMap(([key, id]) => (id ? [`antigravity:${key}:${id}`] : [])),
  };
}

interface Row {
  readonly idx: number;
  readonly model: string;
  readonly modelId: number;
  readonly timestampMs: number | null;
  readonly usages: readonly Usage[];
}

/** A step and a generation hold the same facts under different field numbers. */
function readRow(idx: number, bytes: unknown, isStep: boolean): Row {
  const root = decode(bytes);
  const data = isStep ? root : decode(bytesAt(root, 1));
  const model = isStep ? nested(data, 24) : data;
  const names = [textAt(model, isStep ? 12 : 19), textAt(model, isStep ? 8 : 21)].map(modelName);
  const primary = bytesAt(data, isStep ? 9 : 4);
  const retries = (data.get(isStep ? 28 : 17) ?? []).map((retry) => bytesAt(decode(retry), 2));
  const usages = [primary, ...retries].flatMap((usage) => (usage ? [readUsage(usage)] : []));
  return {
    idx,
    model:
      names.find(isConcreteModel) ?? names.find((name) => name && !/^model[_-]/.test(name)) ?? "",
    modelId: numberAt(model, isStep ? 1 : 3) || (primary && usages[0]?.modelId) || 0,
    timestampMs: isStep
      ? (timestampOf(nested(data, 8)) ?? timestampOf(nested(data, 1)))
      : timestampOf(nested(nested(data, 9), 4)),
    usages,
  };
}

function fileUriToPath(uri: string): string | undefined {
  try {
    const { protocol, pathname } = new URL(uri);
    if (protocol !== "file:") return undefined;
    const path = decodeURIComponent(pathname);
    const [, drive, rest = ""] = /^\/([a-zA-Z]):(?:\/(.*))?$/.exec(path) ?? [];
    return drive ? `${drive.toUpperCase()}:\\${rest.replaceAll("/", "\\")}` : path || undefined;
  } catch {
    return undefined;
  }
}

function workspaceOf(meta: Message): string | undefined {
  const workspace = nested(meta, 1);
  return fileUriToPath(textAt(workspace, 1) || textAt(workspace, 2) || textAt(meta, 7));
}

interface Trajectory {
  readonly timestampMs: number | null;
  readonly cwd?: string;
  readonly parentSessionId?: string;
}

function readTrajectory(db: Database): Trajectory {
  let timestampMs: number | null = null;
  let cwd: string | undefined;
  let parentSessionId: string | undefined;
  for (const { data } of rowsOf(db, "SELECT data FROM trajectory_metadata_blob")) {
    const meta = decode(data);
    timestampMs ??= timestampOf(nested(meta, 2));
    cwd ??= workspaceOf(meta);
    parentSessionId ??= nonEmptyString(textAt(meta, 5));
  }
  return { timestampMs, cwd, parentSessionId };
}

export interface UsageCandidate {
  readonly record: UsageRecord;
  readonly modelId: number;
  readonly modelQuality: number;
  readonly keys: readonly string[];
  readonly timestampQuality: number;
}

export interface DatabaseUsage {
  readonly candidates: readonly UsageCandidate[];
  readonly models: ReadonlyMap<number, string | null>;
}

/** Null for a database that is not a conversation store, e.g. agy's conversation_summaries.db. */
function readConversation(
  db: Database,
  sessionId: string,
  fallbackTimestamp: number,
): DatabaseUsage | null {
  db.exec("PRAGMA busy_timeout = 100");
  db.exec("BEGIN");
  const tables = new Set(
    rowsOf(db, "SELECT name FROM sqlite_master WHERE type = 'table'").map(({ name }) => name),
  );
  if (!tables.has("gen_metadata") && !tables.has("steps")) return null;
  const readRows = (table: string, column: string, isStep: boolean): Row[] => {
    const rows: Row[] = [];
    if (!tables.has(table)) return rows;
    // Rows can hold megabytes of context, so stream them.
    const stored = db.prepare(`SELECT idx, ${column} AS data FROM ${table} ORDER BY rowid`);
    for (const { idx, data } of stored.iterate() as Iterable<Fields>) {
      if (isStep && data === null) continue;
      if (typeof idx !== "number") throw new Error("Antigravity row without idx");
      rows.push(readRow(idx, data, isStep));
    }
    return rows.sort((a, b) => a.idx - b.idx);
  };
  const generations = readRows("gen_metadata", "data", false);
  const steps = readRows("steps", "metadata", true);
  const trajectory = tables.has("trajectory_metadata_blob")
    ? readTrajectory(db)
    : { timestampMs: null };

  const models = new Map<number, string | null>();
  for (const { modelId, model } of [...generations, ...steps]) {
    if (modelId > 0 && isConcreteModel(model)) rememberModel(models, modelId, model);
  }
  const generationAt = new Map(generations.map((row) => [row.idx, row]));
  const candidatesIn = (source: string, rows: readonly Row[]) =>
    rows.flatMap((row, index) =>
      row.usages.flatMap(({ totals, keys, ...usage }, usageIndex): UsageCandidate[] => {
        if (totalTokens(totals) === 0) return [];
        const modelId = usage.modelId || row.modelId;
        // A retry can use a different model than its enclosing generation or step.
        const named = [row, source === "step" ? generationAt.get(row.idx) : undefined].find(
          (at) => at?.model && (modelId === 0 || at.modelId === modelId),
        );
        const model = named?.model ?? "";
        const timestampMs = row.timestampMs ?? trajectory.timestampMs;
        return [
          {
            record: {
              provider: "antigravity",
              sessionId,
              cwd: trajectory.cwd,
              parentSessionId: trajectory.parentSessionId,
              timestampMs: timestampMs ?? fallbackTimestamp,
              model,
              totals,
              reportedCostUsd: null,
              speed: "standard",
              dedupeKey: keys[0] ?? `antigravity:${sessionId}:${source}:${index}:${usageIndex}`,
            },
            modelId,
            modelQuality: isConcreteModel(model) ? 4 : model ? 1 : 0,
            keys,
            timestampQuality: row.timestampMs !== null ? 2 : timestampMs !== null ? 1 : 0,
          },
        ];
      }),
    );
  return {
    candidates: [...candidatesIn("step", steps), ...candidatesIn("generation", generations)],
    models,
  };
}

/** One billed request, merged from every candidate that shares an identity key with it. */
interface Group extends Omit<UsageCandidate, "keys" | "modelId"> {
  readonly keys: string[];
  readonly order: number;
  readonly size: number;
  readonly file: number;
}

/** Names each candidate's model from what all databases taught, then merges the copies. */
function resolveRecords(databases: readonly DatabaseUsage[]): Pick<Group, "record" | "file">[] {
  const models = new Map<number, string | null>();
  for (const database of databases)
    for (const [id, model] of database.models) rememberModel(models, id, model);

  const nameOf = ({ modelId, modelQuality, record }: UsageCandidate): [string, number] => {
    if (modelQuality === 4) return [record.model, modelQuality];
    const learned = models.get(modelId);
    if (learned) return [learned, 3];
    const fallback = learned === null ? undefined : MODEL_IDS.get(modelId);
    if (fallback !== undefined) return [fallback, 2];
    const unknown = modelId > 0 ? `antigravity-model-${modelId}` : "antigravity-unknown";
    return [record.model || unknown, modelQuality];
  };

  const groups = new Set<Group>();
  const groupOf = new Map<string, Group>();
  const merge = (a: Group, b: Group): Group => {
    const [target, source] = a.size < b.size ? [b, a] : [a, b];
    const [first, other] = a.order < b.order ? [a, b] : [b, a];
    const named = other.modelQuality > first.modelQuality ? other : first;
    const isBetterDated =
      other.timestampQuality === first.timestampQuality
        ? other.record.timestampMs < first.record.timestampMs
        : other.timestampQuality > first.timestampQuality;
    const dated = isBetterDated ? other : first;
    const record = {
      ...first.record,
      cwd: first.record.cwd ?? other.record.cwd,
      parentSessionId: first.record.parentSessionId ?? other.record.parentSessionId,
      model: named.record.model,
      timestampMs: dated.record.timestampMs,
      totals: tokenTotals((field) => Math.max(a.record.totals[field], b.record.totals[field])),
    };
    for (const key of source.keys) groupOf.set(key, target);
    target.keys.push(...source.keys);
    groups.delete(source);
    return Object.assign(target, {
      record,
      modelQuality: named.modelQuality,
      timestampQuality: dated.timestampQuality,
      order: first.order,
      size: a.size + b.size,
      file: first.file,
    });
  };

  let order = 0;
  for (const [file, { candidates }] of databases.entries()) {
    for (const candidate of candidates) {
      const [model, modelQuality] = nameOf(candidate);
      const { timestampQuality } = candidate;
      const record = { ...candidate.record, model };
      let group: Group = {
        record,
        modelQuality,
        timestampQuality,
        keys: [],
        order: order++,
        size: 1,
        file,
      };
      groups.add(group);
      for (const key of candidate.keys) {
        const known = groupOf.get(key);
        if (known === undefined) {
          groupOf.set(key, group);
          group.keys.push(key);
        } else if (known !== group) group = merge(group, known);
      }
    }
  }
  return Array.from(groups, ({ record, file }) => {
    const rateModel = antigravityRateModel(record.model);
    return { record: rateModel === record.model ? record : { ...record, rateModel }, file };
  });
}

export interface AntigravityScan {
  readonly files: Array<{ readonly root: string; readonly path: string; records: UsageRecord[] }>;
  /** Paths that could not be read. */
  readonly errors: string[];
}

const stamp = ({ size, mtimeMs, ctimeMs }: Stats) => `${size}:${mtimeMs}:${ctimeMs}`;

/** WAL holds new rows, and ctime catches restored mtimes. */
async function fingerprintOf(path: string, hasWal: boolean) {
  const stat = await statFile(path);
  const wal = hasWal ? await statFile(`${path}-wal`).then(stamp, () => "-") : "-";
  return { fingerprint: `${stamp(stat)}/${wal}`, mtimeMs: stat.mtimeMs };
}

/** Header bytes 18 and 19 are 2 in WAL mode: https://www.sqlite.org/fileformat.html */
async function isWalDatabase(path: string): Promise<boolean> {
  const file = await NodeFS.open(path);
  try {
    const { buffer } = await file.read(Buffer.alloc(20), 0, 20, 0);
    return buffer[18] === 2 && buffer[19] === 2;
  } finally {
    await file.close();
  }
}

function immutableUrl(path: string): string {
  const url = NodeURL.pathToFileURL(path);
  url.searchParams.set("immutable", "1");
  return url.href;
}

interface DiscoveredDatabase {
  readonly root: string;
  readonly path: string;
  readonly canonical: string;
  readonly hasWal: boolean;
}

/** Every `.db` below `root`, in name order; directories that cannot be listed land in `errors`. */
async function listDatabases(root: string) {
  const databases: DiscoveredDatabase[] = [];
  const errors: string[] = [];
  const walk = async (directory: string, realDirectory: string): Promise<void> => {
    const entries = await NodeFS.readdir(directory, { withFileTypes: true }).catch(
      (error: unknown) => {
        if (errorCode(error) !== "ENOENT") errors.push(directory);
        return [];
      },
    );
    const logs = new Set(
      entries.map((entry) => entry.name).filter((name) => name.endsWith("-wal")),
    );
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      const path = NodePath.join(directory, entry.name);
      const canonical = NodePath.join(realDirectory, entry.name);
      if (entry.isDirectory()) await walk(path, canonical);
      else if (entry.isFile() && entry.name.endsWith(".db")) {
        databases.push({ root, path, canonical, hasWal: logs.has(`${entry.name}-wal`) });
      }
    }
  };
  await walk(root, await realPath(root));
  return { databases, errors };
}

/** A database's decoded usage, good for as long as its DB and WAL still have this fingerprint. */
export interface DatabaseEntry {
  readonly fingerprint: string;
  readonly data: DatabaseUsage | null;
}

/**
 * Returns a reader that caches each database's decoded usage in `entries`, which it updates in
 * place, so what an earlier run saved is not decoded again. Records are deduplicated across every
 * database one call reads.
 */
export function createAntigravityReader(
  entries: Map<string, DatabaseEntry> = new Map(),
  loadSqlite: () => Promise<Sqlite | null> = () => import("node:sqlite").catch(() => null),
): (roots: readonly string[], sinceMs: number) => Promise<AntigravityScan> {
  let last: {
    readonly databases: readonly DatabaseUsage[];
    readonly records: ReturnType<typeof resolveRecords>;
  } = { databases: [], records: [] };

  const read = async (sqlite: Sqlite, { path, canonical, hasWal }: DiscoveredDatabase) => {
    const { fingerprint, mtimeMs } = await fingerprintOf(path, hasWal);
    const cached = entries.get(canonical);
    if (cached?.fingerprint === fingerprint) return cached.data;
    const readFrom = (location: string) =>
      withDatabase(sqlite, location, (db) =>
        readConversation(db, NodePath.basename(path, ".db"), mtimeMs),
      );
    let data: DatabaseUsage | null;
    try {
      data = readFrom(path);
    } catch (error) {
      // Apple's SQLite, which Bun uses on macOS, cannot read a WAL database without its -wal file.
      if (hasWal || !(await isWalDatabase(path))) throw error;
      data = readFrom(immutableUrl(path));
      // An immutable read takes no lock, so it counts only if nothing wrote to the file meanwhile.
      if ((await fingerprintOf(path, true)).fingerprint !== fingerprint) throw error;
    }
    entries.set(canonical, { fingerprint, data });
    return data;
  };

  return async (roots, sinceMs) => {
    const sqlite = await loadSqlite();
    if (sqlite === null) return { files: [], errors: [...roots] };
    const listed = await Promise.all(roots.map(listDatabases));
    const errors = listed.flatMap((root) => root.errors);
    const found = new Map<string, DiscoveredDatabase>();
    for (const database of listed.flatMap((root) => root.databases)) {
      if (!found.has(database.canonical)) found.set(database.canonical, database);
    }
    const discovered = [...found.values()];
    const results = await mapLimit(discovered, STAT_CONCURRENCY, (database) =>
      read(sqlite, database).catch(() => undefined),
    );
    for (const canonical of entries.keys()) if (!found.has(canonical)) entries.delete(canonical);

    const files: AntigravityScan["files"] = [];
    const databases: DatabaseUsage[] = [];
    for (const [index, { root, path }] of discovered.entries()) {
      const data = results[index];
      if (data === undefined) errors.push(path);
      if (!data) continue;
      databases.push(data);
      files.push({ root, path, records: [] });
    }
    const isUnchanged =
      last.databases.length === databases.length &&
      last.databases.every((data, index) => data === databases[index]);
    if (!isUnchanged) last = { databases, records: resolveRecords(databases) };
    for (const { record, file } of last.records) {
      if (record.timestampMs >= sinceMs) files[file]!.records.push(record);
    }
    return { files, errors };
  };
}

/** `$ANTIGRAVITY_DATA_DIR` (comma separated), else Antigravity's default data homes. */
export function antigravityRoots(environment: NodeJS.ProcessEnv, home: string): string[] {
  const configured = pathList(environment["ANTIGRAVITY_DATA_DIR"]);
  if (configured.length > 0) return configured.map((path) => NodePath.normalize(path));
  const names = ["antigravity", "antigravity-cli", "antigravity-ide", "antigravity-backup"];
  return [
    ...names.map((name) => NodePath.join(home, ".gemini", name)),
    NodePath.join(home, ".config", "antigravity"),
  ];
}

/** A root's `conversations` folder when it has one, else the root itself. */
export async function antigravityConversationDirs(roots: readonly string[]): Promise<string[]> {
  const dirs = roots.map(async (root) => {
    const resolved = await realPath(root);
    const conversations = NodePath.join(resolved, "conversations");
    return realPath((await exists(conversations)) ? conversations : resolved);
  });
  return [...new Set(await Promise.all(dirs))];
}
