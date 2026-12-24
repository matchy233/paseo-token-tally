// Ported from T3 Code (MIT, Copyright (c) 2026 T3 Tools Inc.)
// Sources: apps/server/src/provider/Drivers/antigravityUsageReader.ts and AntigravityUsage.ts.
// Antigravity keeps each conversation in a SQLite database whose rows hold protobuf metadata.
import * as NodeFSSync from "node:fs";
import * as NodeFS from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import * as NodeUtil from "node:util";

import type { TokenTotals } from "../../shared/contracts/usage.js";
import { nonEmptyString, originFields, type UsageRecord } from "./records.js";

const STAT_CONCURRENCY = 32;
const statFile = NodeUtil.promisify(NodeFSSync.stat);

type FieldValue = number | bigint | Uint8Array;
type Fields = Map<number, FieldValue[]>;

class ProtoReader {
  #offset = 0;
  constructor(readonly bytes: Uint8Array) {}

  get done(): boolean {
    return this.#offset >= this.bytes.length;
  }

  varint(): number | bigint {
    let value = 0n;
    for (let shift = 0n; shift < 70n; shift += 7n) {
      const byte = this.bytes[this.#offset++];
      if (byte === undefined || (shift === 63n && byte > 1))
        throw new Error("Invalid Antigravity protobuf varint");
      value |= BigInt(byte & 127) << shift;
      if (byte < 128) return value > BigInt(Number.MAX_SAFE_INTEGER) ? value : Number(value);
    }
    throw new Error("Invalid Antigravity protobuf varint");
  }

  slice(length: number | bigint): Uint8Array {
    if (typeof length !== "number") throw new Error("Invalid protobuf field length");
    if (length > this.bytes.length - this.#offset) throw new Error("Truncated protobuf field");
    const value = this.bytes.subarray(this.#offset, this.#offset + length);
    this.#offset += length;
    return value;
  }
}

const FIXED_LENGTHS: Record<number, number> = { 1: 8, 5: 4 };

/** Decodes one protobuf message into its fields. Fixed-width fields are skipped. */
function fields(bytes: Uint8Array): Fields {
  const reader = new ProtoReader(bytes);
  const result: Fields = new Map();
  while (!reader.done) {
    const tag = reader.varint();
    if (typeof tag !== "number" || tag < 8) throw new Error("Invalid protobuf field");
    const number = Math.floor(tag / 8);
    const wire = tag % 8;
    let value: FieldValue;
    if (wire === 0) value = reader.varint();
    else if (wire === 2) value = reader.slice(reader.varint());
    else if (FIXED_LENGTHS[wire] !== undefined) {
      reader.slice(FIXED_LENGTHS[wire]);
      continue;
    } else throw new Error("Unsupported protobuf wire type");
    const entries = result.get(number) ?? [];
    entries.push(value);
    result.set(number, entries);
  }
  return result;
}

const numberAt = (value: Fields, key: number) => {
  const entry = value.get(key)?.[0];
  return typeof entry === "number" ? entry : 0;
};
const bytesAt = (value: Fields, key: number) => {
  const entry = value.get(key)?.[0];
  return entry instanceof Uint8Array ? entry : undefined;
};
const nested = (value: Fields, key: number) => {
  const bytes = bytesAt(value, key);
  return bytes === undefined ? new Map<number, FieldValue[]>() : fields(bytes);
};
const textAt = (value: Fields, key: number) => {
  const bytes = bytesAt(value, key);
  return bytes === undefined ? "" : new TextDecoder("utf-8", { fatal: true }).decode(bytes).trim();
};
const timestamp = (value: Fields) => {
  const seconds = numberAt(value, 1);
  return seconds > 0 ? seconds * 1000 + Math.floor(numberAt(value, 2) / 1_000_000) : null;
};

// Offline fallback for records without names. New names are learned from the scanned metadata.
// Cross-checked against ccusage's Antigravity parser and mrexodia/agent-cost-dashboard.
const MODEL_IDS: Record<number, string> = {
  246: "gemini-2.5-pro",
  312: "gemini-2.5-flash",
  313: "gemini-2.5-flash-thinking",
  329: "gemini-2.5-flash-thinking",
  330: "gemini-2.5-flash-lite",
  281: "claude-sonnet-4",
  282: "claude-sonnet-4",
  290: "claude-opus-4",
  291: "claude-opus-4",
  333: "claude-sonnet-4-5",
  334: "claude-sonnet-4-5",
  340: "claude-haiku-4-5",
  341: "claude-haiku-4-5",
  342: "gpt-oss-120b-medium",
  1026: "claude-opus-4-6",
  1035: "claude-sonnet-4-6",
  1016: "gemini-3.1-pro",
  1036: "gemini-3.1-pro",
  1037: "gemini-3.1-pro",
  1018: "gemini-3-flash-preview",
  1084: "gemini-3-flash-preview",
  1047: "gemini-3-flash-preview",
  1020: "gemini-3.5-flash-medium",
  1021: "gemini-3.1-flash-image",
  1050: "gemini-3.1-flash-lite",
  1071: "gemini-3.6-flash-high",
  1072: "gemini-3.6-flash-medium",
  1073: "gemini-3.6-flash-low",
  1132: "gemini-3.5-flash-high",
  1133: "gemini-3.5-flash-high",
  1187: "gemini-3.5-flash-extra-low",
  1196: "gemini-3.6-flash",
  1266: "gemini-3.6-flash",
  1298: "gemini-3.7-flash-high",
  1299: "gemini-3.7-flash-medium",
  1300: "gemini-3.7-flash-low",
  1301: "gemini-3.7-flash-tiered",
  1318: "gemini-3.8-flash-high",
  1319: "gemini-3.8-flash-medium",
  1320: "gemini-3.8-flash-low",
  1322: "gemini-3.8-flash-tiered",
  1402: "claude-opus-5-5",
  1417: "gemini-4-argon",
  1418: "gemini-4-argon",
  1419: "gemini-4-argon",
  1427: "gemini-4-carbon",
  1437: "gemini-4-carbon",
  1525: "gemini-4-hydrogen",
  1526: "gemini-4-hydrogen",
  1527: "gemini-4-hydrogen",
  1532: "gemini-4-neon",
  1533: "gemini-4-neon",
  1537: "gemini-pro-orchestrator-neon",
  1667: "gemini-pro-orchestrator",
  1669: "gemini-4-hydrogen-orchestrator",
};

const RATE_MODEL_OVERRIDES: Record<string, string> = {
  "gemini-3.7-flash-safety-le": "gemini-3.7-flash",
  "gemini-pro-orchestrator-neon": "gemini-4-neon",
  "gemini-pro-orchestrator-g1-pro": "gemini-4-argon",
  "gemini-pro-orchestrator": "gemini-4-carbon",
};

// Effort and routing variants share the base model's price.
export function antigravityRateModel(model: string): string {
  if (/^gemini-3-flash-(?:agent(?:-[ab])?|[ab])$/.test(model)) return "gemini-3.5-flash";
  const override = RATE_MODEL_OVERRIDES[model];
  if (override !== undefined) return override;
  const base = model.replace(
    /-(?:extra-low|low|medium|high|tiered|control|thinking|agent|orchestrator|trial|n|r)$/,
    "",
  );
  return base === "gemini-3-flash" ? "gemini-3-flash-preview" : base;
}

function withRateModel(record: UsageRecord): UsageRecord {
  const rateModel = antigravityRateModel(record.model);
  return rateModel === record.model ? record : { ...record, rateModel };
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

function isConcreteModel(model: string): boolean {
  return (
    /^(?:gemini-\d|claude-(?:sonnet|opus|haiku)-\d|gpt-)/.test(model) &&
    !/^gemini-3-flash-(?:agent(?:-[ab])?|[ab])$/.test(model)
  );
}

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

interface Metadata {
  model: string;
  modelId: number;
  timestampMs: number | null;
  usages: Fields[];
}

function metadata(bytes: Uint8Array, step: boolean): Metadata {
  const root = fields(bytes);
  if (!step && bytesAt(root, 1) === undefined)
    throw new Error("Missing Antigravity generation metadata");
  const data = step ? root : nested(root, 1);
  const model = step ? nested(data, 24) : data;
  const usage = bytesAt(data, step ? 9 : 4);
  // Copy the usage bytes: subarrays kept in usages would hold each row's whole blob alive.
  const primaryUsage = usage === undefined ? undefined : fields(usage.slice());
  const usages = primaryUsage === undefined ? [] : [primaryUsage];
  for (const retry of data.get(step ? 28 : 17) ?? []) {
    if (!(retry instanceof Uint8Array)) throw new Error("Invalid retry metadata");
    const retryUsage = bytesAt(fields(retry), 2);
    if (retryUsage !== undefined) usages.push(fields(retryUsage.slice()));
  }
  const names = [textAt(model, step ? 12 : 19), textAt(model, step ? 8 : 21)].map(modelName);
  return {
    model:
      names.find(isConcreteModel) ?? names.find((name) => name && !/^model[_-]/.test(name)) ?? "",
    modelId:
      numberAt(model, step ? 1 : 3) || (primaryUsage === undefined ? 0 : numberAt(primaryUsage, 1)),
    timestampMs: step
      ? (timestamp(nested(data, 8)) ?? timestamp(nested(data, 1)))
      : timestamp(nested(nested(data, 9), 4)),
    usages,
  };
}

function blob(value: unknown): Uint8Array {
  if (!(value instanceof Uint8Array)) throw new Error("Invalid Antigravity metadata blob");
  return value;
}

export interface UsageCandidate {
  record: UsageRecord;
  modelId: number;
  modelQuality: number;
  keys: readonly string[];
  timestampQuality: number;
}

interface IndexedMetadata {
  readonly idx: number;
  readonly entry: Metadata;
}

function usageTotals(usage: Fields): TokenTotals {
  const outputTokens = Math.max(numberAt(usage, 3), numberAt(usage, 9) + numberAt(usage, 10));
  return {
    uncachedInputTokens: numberAt(usage, 2),
    cachedInputTokens: numberAt(usage, 5),
    cacheCreationTokens: numberAt(usage, 4),
    outputTokens,
    reasoningTokens: Math.min(outputTokens, numberAt(usage, 9)),
  };
}

interface TrajectoryMeta {
  readonly timestampMs: number | null;
  readonly cwd?: string;
  readonly parentSessionId?: string;
}

function fileUriToPath(uri: string): string | undefined {
  let pathname: string;
  try {
    const url = new URL(uri);
    if (url.protocol !== "file:") return undefined;
    pathname = decodeURIComponent(url.pathname);
  } catch {
    return undefined;
  }
  const win = /^\/([a-zA-Z]):(?:\/(.*))?$/.exec(pathname);
  if (win !== null) return `${win[1]!.toUpperCase()}:\\${(win[2] ?? "").replaceAll("/", "\\")}`;
  return pathname || undefined;
}

function readTrajectoryMeta(
  db: InstanceType<Sqlite["DatabaseSync"]>,
  tables: ReadonlySet<unknown>,
): TrajectoryMeta {
  if (!tables.has("trajectory_metadata_blob")) return { timestampMs: null };
  let timestampMs: number | null = null;
  let cwd: string | undefined;
  let parentSessionId: string | undefined;
  for (const row of db.prepare("SELECT data FROM trajectory_metadata_blob").all() as Row[]) {
    const meta = fields(blob(row["data"]));
    timestampMs ??= timestamp(nested(meta, 2));
    if (cwd === undefined) {
      const workspace = nested(meta, 1);
      const uri = textAt(workspace, 1) || textAt(workspace, 2) || textAt(meta, 7);
      cwd = uri ? fileUriToPath(uri) : undefined;
    }
    parentSessionId ??= nonEmptyString(textAt(meta, 5));
  }
  return { timestampMs, ...originFields(cwd, parentSessionId) };
}

function usageCandidates(
  sessionId: string,
  generations: readonly IndexedMetadata[],
  steps: readonly IndexedMetadata[],
  trajectory: TrajectoryMeta,
  fallbackTimestamp: number,
): UsageCandidate[] {
  const candidates: UsageCandidate[] = [];
  const generationModels = new Map(generations.map(({ idx, entry }) => [idx, entry]));
  const origin = originFields(trajectory.cwd, trajectory.parentSessionId);
  for (const [source, entries] of [
    ["step", steps],
    ["generation", generations],
  ] as const) {
    for (const [index, { idx, entry }] of entries.entries()) {
      for (const [usageIndex, usage] of entry.usages.entries()) {
        const modelId = numberAt(usage, 1) || entry.modelId;
        const generation = source === "step" ? generationModels.get(idx) : undefined;
        // A retry can use a different model than its enclosing generation or step.
        const matches = (metadata: Metadata) => modelId === 0 || metadata.modelId === modelId;
        const model =
          matches(entry) && entry.model
            ? entry.model
            : generation && matches(generation)
              ? generation.model
              : "";
        const totals = usageTotals(usage);
        if (
          totals.uncachedInputTokens +
            totals.cachedInputTokens +
            totals.cacheCreationTokens +
            totals.outputTokens ===
          0
        ) {
          continue;
        }
        const keys = ([11, 12, 7] as const).flatMap((key) => {
          const id = textAt(usage, key);
          return id ? [`antigravity:${key}:${id}`] : [];
        });
        candidates.push({
          record: {
            provider: "antigravity",
            sessionId,
            ...origin,
            timestampMs: entry.timestampMs ?? trajectory.timestampMs ?? fallbackTimestamp,
            model,
            totals,
            reportedCostUsd: null,
            speed: "standard",
            dedupeKey: keys[0] ?? `antigravity:${sessionId}:${source}:${index}:${usageIndex}`,
          },
          modelId,
          modelQuality: isConcreteModel(model) ? 4 : model ? 1 : 0,
          keys,
          timestampQuality:
            entry.timestampMs !== null ? 2 : trajectory.timestampMs !== null ? 1 : 0,
        });
      }
    }
  }
  return candidates;
}

export interface DatabaseUsage {
  readonly candidates: readonly UsageCandidate[];
  readonly models: ReadonlyMap<number, string | null>;
}

type Sqlite = Pick<typeof import("node:sqlite"), "DatabaseSync">;
type Row = Record<string, unknown>;

/** Null for a database that is not a conversation store, e.g. agy's conversation_summaries.db. */
function readDatabase(
  sqlite: Sqlite,
  path: string,
  sessionId: string,
  fallbackTimestamp: number,
): DatabaseUsage | null {
  const db = new sqlite.DatabaseSync(path, { readOnly: true });
  try {
    db.exec("PRAGMA busy_timeout = 100");
    db.exec("BEGIN");
    const tables = new Set(
      (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as Row[]).map(
        (row) => row["name"],
      ),
    );
    if (!tables.has("gen_metadata") && !tables.has("steps")) return null;
    // Rows can hold megabytes of context, so stream them; sort by idx, which need not follow rowid.
    const readMetadata = (query: string, step: boolean): IndexedMetadata[] => {
      const entries: IndexedMetadata[] = [];
      for (const row of db.prepare(query).iterate() as Iterable<Row>) {
        if (step && row["data"] === null) continue;
        const idx = row["idx"];
        if (typeof idx !== "number") throw new Error(`Antigravity row without idx in ${path}`);
        entries.push({ idx, entry: metadata(blob(row["data"]), step) });
      }
      return entries.sort((a, b) => a.idx - b.idx);
    };
    const generations = tables.has("gen_metadata")
      ? readMetadata("SELECT idx, data FROM gen_metadata ORDER BY rowid", false)
      : [];
    const trajectory = readTrajectoryMeta(db, tables);
    const steps = tables.has("steps")
      ? readMetadata("SELECT idx, metadata AS data FROM steps ORDER BY rowid", true)
      : [];
    const models = new Map<number, string | null>();
    for (const { entry } of [...generations, ...steps]) {
      if (entry.modelId > 0 && isConcreteModel(entry.model))
        rememberModel(models, entry.modelId, entry.model);
    }
    return {
      candidates: usageCandidates(sessionId, generations, steps, trajectory, fallbackTimestamp),
      models,
    };
  } finally {
    db.close();
  }
}

/** Groups candidates that share an identity key; each group becomes one record. */
class CandidateGroups {
  readonly #groups: Array<
    UsageCandidate & { parent: number; size: number; owner: number; fileIndex: number }
  > = [];
  readonly #identities = new Map<string, number>();

  #find(index: number): number {
    let root = index;
    while (this.#groups[root]!.parent !== root) root = this.#groups[root]!.parent;
    while (index !== root) {
      const parent = this.#groups[index]!.parent;
      this.#groups[index]!.parent = root;
      index = parent;
    }
    return root;
  }

  #merge(left: number, right: number) {
    let a = this.#find(left);
    let b = this.#find(right);
    if (a === b) return;
    if (this.#groups[a]!.size < this.#groups[b]!.size) [a, b] = [b, a];
    const target = this.#groups[a]!;
    const source = this.#groups[b]!;
    const first = target.owner < source.owner ? target : source;
    const other = first === target ? source : target;
    const bestModel =
      source.modelQuality === target.modelQuality
        ? first
        : source.modelQuality > target.modelQuality
          ? source
          : target;
    const bestTime =
      source.timestampQuality > target.timestampQuality ||
      (source.timestampQuality === target.timestampQuality &&
        source.record.timestampMs < target.record.timestampMs)
        ? source
        : target;
    const x = target.record.totals;
    const y = source.record.totals;
    target.record = {
      ...first.record,
      ...originFields(
        first.record.cwd ?? other.record.cwd,
        first.record.parentSessionId ?? other.record.parentSessionId,
      ),
      model: bestModel.record.model,
      timestampMs: bestTime.record.timestampMs,
      totals: {
        uncachedInputTokens: Math.max(x.uncachedInputTokens, y.uncachedInputTokens),
        cachedInputTokens: Math.max(x.cachedInputTokens, y.cachedInputTokens),
        cacheCreationTokens: Math.max(x.cacheCreationTokens, y.cacheCreationTokens),
        outputTokens: Math.max(x.outputTokens, y.outputTokens),
        reasoningTokens: Math.max(x.reasoningTokens, y.reasoningTokens),
      },
    };
    target.timestampQuality = bestTime.timestampQuality;
    target.modelQuality = bestModel.modelQuality;
    target.owner = first.owner;
    target.fileIndex = first.fileIndex;
    target.size += source.size;
    source.parent = a;
  }

  add(candidate: UsageCandidate, fileIndex: number) {
    const index = this.#groups.length;
    this.#groups.push({ ...candidate, parent: index, size: 1, owner: index, fileIndex });
    for (const key of candidate.keys) {
      const existing = this.#identities.get(key);
      if (existing !== undefined) this.#merge(index, existing);
      this.#identities.set(key, index);
    }
  }

  *roots(): Generator<{ record: UsageRecord; fileIndex: number }> {
    for (const [index, group] of this.#groups.entries()) {
      if (group.parent === index) yield { record: group.record, fileIndex: group.fileIndex };
    }
  }
}

function resolveModel(
  candidate: UsageCandidate,
  models: ReadonlyMap<number, string | null>,
): UsageCandidate {
  const learned = models.get(candidate.modelId);
  const fallback = learned === null ? undefined : MODEL_IDS[candidate.modelId];
  const model =
    (candidate.modelQuality === 4 ? candidate.record.model : "") ||
    learned ||
    fallback ||
    candidate.record.model ||
    (candidate.modelId > 0 ? `antigravity-model-${candidate.modelId}` : "antigravity-unknown");
  return {
    ...candidate,
    record: { ...candidate.record, model },
    modelQuality:
      candidate.modelQuality === 4 ? 4 : learned ? 3 : fallback ? 2 : candidate.modelQuality,
  };
}

export interface AntigravityScan {
  readonly files: Array<{ readonly root: string; readonly path: string; records: UsageRecord[] }>;
  /** Paths that could not be read. */
  readonly errors: string[];
}

async function fingerprint(
  path: string,
  hasWal: boolean,
): Promise<{ readonly fingerprint: string; readonly mtimeMs: number }> {
  const stat = await statFile(path);
  const dbPart = `${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}`;
  if (!hasWal) return { fingerprint: `${dbPart}/-`, mtimeMs: stat.mtimeMs };
  // WAL holds new rows, and ctime catches restored mtimes.
  const walPart = await statFile(`${path}-wal`).then(
    (wal) => `${wal.size}:${wal.mtimeMs}:${wal.ctimeMs}`,
    () => "-",
  );
  return { fingerprint: `${dbPart}/${walPart}`, mtimeMs: stat.mtimeMs };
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

const isMissing = (error: unknown) =>
  error instanceof Error && "code" in error && error.code === "ENOENT";

interface DiscoveredDatabase {
  readonly root: string;
  readonly path: string;
  readonly canonical: string;
  readonly hasWal: boolean;
}

/** Every `.db` below `root`, in name order; directories that cannot be listed land in `errors`. */
async function listDatabases(root: string, errors: string[]): Promise<DiscoveredDatabase[]> {
  const realRoot = await NodeFS.realpath(root).catch(() => root);
  const walk = async (directory: string, realDirectory: string): Promise<DiscoveredDatabase[]> => {
    let entries;
    try {
      entries = await NodeFS.readdir(directory, { withFileTypes: true });
    } catch (error) {
      if (!isMissing(error)) errors.push(directory);
      return [];
    }
    const walNames = new Set<string>();
    for (const entry of entries) {
      if (entry.name.endsWith("-wal")) walNames.add(entry.name);
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    const found: DiscoveredDatabase[] = [];
    for (const entry of entries) {
      const path = NodePath.join(directory, entry.name);
      const canonical = NodePath.join(realDirectory, entry.name);
      if (entry.isDirectory()) found.push(...(await walk(path, canonical)));
      else if (entry.isFile() && entry.name.endsWith(".db")) {
        found.push({ root, path, canonical, hasWal: walNames.has(`${entry.name}-wal`) });
      }
    }
    return found;
  };
  return walk(root, realRoot);
}

/** A database's decoded usage, good for as long as its DB and WAL still have this fingerprint. */
export interface DatabaseEntry {
  readonly fingerprint: string;
  readonly data: DatabaseUsage | null;
}

/** Keeps each database's decoded usage until its DB or WAL fingerprint changes. */
class DatabaseCache {
  readonly #entries: Map<string, DatabaseEntry>;

  constructor(entries: Map<string, DatabaseEntry>) {
    this.#entries = entries;
  }

  async read(
    sqlite: Sqlite,
    path: string,
    canonical: string,
    hasWal: boolean,
  ): Promise<DatabaseUsage | null> {
    const { fingerprint: print, mtimeMs } = await fingerprint(path, hasWal);
    const cached = this.#entries.get(canonical);
    if (cached?.fingerprint === print) return cached.data;
    const sessionId = NodePath.basename(path, ".db");
    let data: DatabaseUsage | null;
    try {
      data = readDatabase(sqlite, path, sessionId, mtimeMs);
    } catch (error) {
      // Apple's SQLite, which Bun uses on macOS, cannot read a WAL database without its -wal file.
      if (hasWal || !(await isWalDatabase(path))) throw error;
      data = readDatabase(sqlite, immutableUrl(path), sessionId, mtimeMs);
      // An immutable read takes no lock, so it counts only if nothing wrote to the file meanwhile.
      if ((await fingerprint(path, true)).fingerprint !== print) throw error;
    }
    this.#entries.set(canonical, { fingerprint: print, data });
    return data;
  }

  keepOnly(visited: ReadonlySet<string>) {
    for (const key of this.#entries.keys()) if (!visited.has(key)) this.#entries.delete(key);
  }
}

/** Model ids learned from every database, then each candidate merged with its copies. */
function resolveRecords(pending: ReadonlyArray<{ data: DatabaseUsage; fileIndex: number }>) {
  const models = new Map<number, string | null>();
  for (const { data } of pending)
    for (const [id, model] of data.models) rememberModel(models, id, model);
  const groups = new CandidateGroups();
  for (const { data, fileIndex } of pending) {
    for (const candidate of data.candidates) groups.add(resolveModel(candidate, models), fileIndex);
  }
  return groups.roots();
}

async function readAllDatabases(
  discovered: readonly DiscoveredDatabase[],
  cache: DatabaseCache,
  sqlite: Sqlite,
): Promise<Array<{ readonly data: DatabaseUsage | null; readonly failed: boolean }>> {
  const results: Array<{ readonly data: DatabaseUsage | null; readonly failed: boolean }> =
    Array.from({ length: discovered.length });
  const queue = discovered.entries();
  const worker = async () => {
    for (const [index, item] of queue) {
      try {
        results[index] = {
          data: await cache.read(sqlite, item.path, item.canonical, item.hasWal),
          failed: false,
        };
      } catch {
        results[index] = { data: null, failed: true };
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(STAT_CONCURRENCY, discovered.length) }, worker));
  return results;
}

async function discoverDatabases(
  roots: readonly string[],
  errors: string[],
): Promise<{ readonly discovered: DiscoveredDatabase[]; readonly visited: Set<string> }> {
  const visited = new Set<string>();
  const discovered: DiscoveredDatabase[] = [];
  const listedByRoot = await Promise.all(
    roots.map(async (root) => {
      const rootErrors: string[] = [];
      const items = await listDatabases(root, rootErrors);
      return { items, rootErrors };
    }),
  );
  for (const { items, rootErrors } of listedByRoot) {
    errors.push(...rootErrors);
    for (const item of items) {
      if (visited.has(item.canonical)) continue;
      visited.add(item.canonical);
      discovered.push(item);
    }
  }
  return { discovered, visited };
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
  const cache = new DatabaseCache(entries);
  let lastResolved: {
    readonly pending: ReadonlyArray<{ readonly data: DatabaseUsage; readonly fileIndex: number }>;
    readonly records: ReadonlyArray<{ readonly record: UsageRecord; readonly fileIndex: number }>;
  } | null = null;
  return async (roots, sinceMs) => {
    const files: AntigravityScan["files"] = [];
    const errors: string[] = [];
    const sqlite = await loadSqlite();
    if (sqlite === null) return { files, errors: [...roots] };
    const { discovered, visited } = await discoverDatabases(roots, errors);
    const readResults = await readAllDatabases(discovered, cache, sqlite);
    const pending: Array<{ readonly data: DatabaseUsage; readonly fileIndex: number }> = [];
    for (let index = 0; index < discovered.length; index += 1) {
      const item = discovered[index]!;
      const result = readResults[index]!;
      if (result.failed) {
        errors.push(item.path);
        continue;
      }
      if (result.data === null) continue;
      pending.push({ data: result.data, fileIndex: files.length });
      files.push({ root: item.root, path: item.path, records: [] });
    }
    cache.keepOnly(visited);
    const samePending =
      lastResolved !== null &&
      lastResolved.pending.length === pending.length &&
      lastResolved.pending.every(
        (prev, index) =>
          prev.data === pending[index]!.data && prev.fileIndex === pending[index]!.fileIndex,
      );
    const resolved =
      samePending && lastResolved !== null
        ? lastResolved.records
        : [...resolveRecords(pending)].map(({ record, fileIndex }) => ({
            record: withRateModel(record),
            fileIndex,
          }));
    if (!samePending) lastResolved = { pending, records: resolved };
    for (const { record, fileIndex } of resolved) {
      if (record.timestampMs >= sinceMs) files[fileIndex]!.records.push(record);
    }
    return { files, errors };
  };
}

/** `$ANTIGRAVITY_DATA_DIR` (comma separated), else Antigravity's default data homes. */
export function antigravityRoots(environment: NodeJS.ProcessEnv, home: string): string[] {
  const configured = environment["ANTIGRAVITY_DATA_DIR"]
    ?.split(",")
    .map((value) => value.trim())
    .filter(Boolean);
  if (configured?.length) return configured.map((value) => NodePath.normalize(value));
  return [
    ...["antigravity", "antigravity-cli", "antigravity-ide", "antigravity-backup"].map((name) =>
      NodePath.join(home, ".gemini", name),
    ),
    NodePath.join(home, ".config", "antigravity"),
  ];
}

/** A root's `conversations` folder when it has one, else the root itself. */
export async function antigravityConversationDirs(roots: readonly string[]): Promise<string[]> {
  const dirs = new Set<string>();
  for (const root of roots) {
    const resolved = await NodeFS.realpath(root).catch(() => root);
    const nested = NodePath.join(resolved, "conversations");
    const dir = await NodeFS.stat(nested).then(
      () => nested,
      () => resolved,
    );
    dirs.add(await NodeFS.realpath(dir).catch(() => dir));
  }
  return [...dirs];
}
