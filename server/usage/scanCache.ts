// Ported from T3 Code (MIT, Copyright (c) 2026 T3 Tools Inc.)
// Source: apps/server/src/usage/usageScanCache.ts, with a smaller file format of its own.
import type { ActivityKind } from "../../shared/contracts/activity.js";
import type { UsageProvider } from "../../shared/contracts/usage.js";
import type { ActivityRecord } from "./activity.js";
import { mergeUsageCopies } from "./aggregate.js";
import { sanitizeGitRemoteUrl, sanitizeProjectKey } from "./gitRemote.js";
import type { ProjectMemory } from "./projectResolver.js";
import type { ProjectInfo } from "./projectRoots.js";
import type { TranscriptFormat, UsageRecord, UsageSpeed } from "./records.js";
import { GUARD_LENGTH, type TranscriptParsePosition } from "./transcripts.js";

const SCAN_CACHE_VERSION = 5;
const LEGACY_SCAN_CACHE_VERSION = 4;
export const SCAN_CACHE_FILE_NAME = `scan-cache-v${SCAN_CACHE_VERSION}.json`;
export const PREVIOUS_SCAN_CACHE_FILE_NAME = `scan-cache-v${LEGACY_SCAN_CACHE_VERSION}.json`;

/** One transcript's parse, keyed in the cache by its path. */
export interface CachedFile {
  readonly size: number;
  readonly mtimeMs: number;
  readonly provider: UsageProvider;
  readonly records: readonly UsageRecord[];
  /** Unterminated tail records stay separate because incremental parsing rereads them. */
  readonly tailRecords: readonly UsageRecord[];
  readonly activities?: readonly ActivityRecord[];
  readonly tailActivities?: readonly ActivityRecord[];
  /** True for entries migrated from v4 whose live files still need a one-time activity backfill. */
  readonly needsActivityBackfill?: boolean;
  readonly malformedRecords: readonly number[];
  readonly position: TranscriptParsePosition;
}

export type ScanCache = Map<string, CachedFile>;

/** The saved document: transcript parses, and the project each working folder had when first seen. */
export interface ScanState {
  readonly files: ScanCache;
  readonly projects: ProjectMemory;
}

const SPEEDS: readonly UsageSpeed[] = ["standard", "fast", "ultrafast"];
const ACTIVITY_KINDS: readonly ActivityKind[] = ["tool", "mcp", "skill", "subagent"];

type SerializedActivity = readonly [
  timestampMs: number,
  sessionIndex: number,
  kind: number,
  namespaceIndex: number | null,
  nameIndex: number,
  calls: number,
  errors: number,
  durationMs: number | null,
  dedupeKey: string | null,
  pathIndex: number | null,
  parentSessionIndex: number | null,
  estInputTokens: number | null,
  estOutputTokens: number | null,
];

type SerializedRecord = readonly [
  timestampMs: number,
  modelIndex: number,
  sessionIndex: number,
  uncachedInputTokens: number,
  cachedInputTokens: number,
  cacheCreationTokens: number,
  outputTokens: number,
  reasoningTokens: number,
  dedupeKey: string | null,
  reportedCostUsd: number | null,
  speed: number,
  rateModelIndex: number | null,
  cacheCreation1hTokens: number,
  modelCalls: number,
  pathIndex: number | null,
  parentSessionIndex: number | null,
];

interface SerializedFile {
  readonly s: number;
  readonly m: number;
  readonly p: UsageProvider;
  readonly r: readonly SerializedRecord[];
  readonly t: readonly SerializedRecord[];
  readonly a?: readonly SerializedActivity[];
  readonly ta?: readonly SerializedActivity[];
  readonly nb?: 1;
  readonly mt: readonly number[];
  readonly o: number;
  readonly gl: number;
  readonly gh: number;
  readonly cs: unknown;
}

class Interner {
  readonly values: string[] = [];
  readonly #index = new Map<string, number>();
  of(value: string): number {
    let index = this.#index.get(value);
    if (index === undefined) {
      index = this.values.length;
      this.values.push(value);
      this.#index.set(value, index);
    }
    return index;
  }
}

export function encodeScanCache(cache: ScanCache, projects: ProjectMemory = new Map()): string {
  const models = new Interner();
  const sessions = new Interner();
  const paths = new Interner();
  const activities = new Interner();
  const encodeRecord = (record: UsageRecord): SerializedRecord => [
    record.timestampMs,
    models.of(record.model),
    sessions.of(record.sessionId),
    record.totals.uncachedInputTokens,
    record.totals.cachedInputTokens,
    record.totals.cacheCreationTokens,
    record.totals.outputTokens,
    record.totals.reasoningTokens,
    record.dedupeKey,
    record.reportedCostUsd,
    SPEEDS.indexOf(record.speed),
    record.rateModel === undefined ? null : models.of(record.rateModel),
    record.cacheCreation1hTokens ?? 0,
    record.modelCalls ?? 1,
    record.cwd === undefined ? null : paths.of(record.cwd),
    record.parentSessionId === undefined ? null : sessions.of(record.parentSessionId),
  ];
  const encodeActivity = (record: ActivityRecord): SerializedActivity => [
    record.timestampMs,
    sessions.of(record.sessionId),
    ACTIVITY_KINDS.indexOf(record.kind),
    record.namespace === undefined ? null : activities.of(record.namespace),
    activities.of(record.name),
    record.calls,
    record.errors,
    record.durationMs ?? null,
    record.dedupeKey,
    record.cwd === undefined ? null : paths.of(record.cwd),
    record.parentSessionId === undefined ? null : sessions.of(record.parentSessionId),
    record.estInputTokens ?? null,
    record.estOutputTokens ?? null,
  ];
  const files: Record<string, SerializedFile> = {};
  for (const [path, entry] of cache) {
    files[path] = {
      s: entry.size,
      m: entry.mtimeMs,
      p: entry.provider,
      r: entry.records.map(encodeRecord),
      t: entry.tailRecords.map(encodeRecord),
      ...(entry.activities?.length ? { a: entry.activities.map(encodeActivity) } : {}),
      ...(entry.tailActivities?.length ? { ta: entry.tailActivities.map(encodeActivity) } : {}),
      ...(entry.needsActivityBackfill ? { nb: 1 as const } : {}),
      mt: entry.malformedRecords,
      o: entry.position.resumeOffset,
      gl: entry.position.guardLength,
      gh: entry.position.guardHash,
      cs: entry.position.state,
    };
  }
  return JSON.stringify({
    version: SCAN_CACHE_VERSION,
    models: models.values,
    sessions: sessions.values,
    paths: paths.values,
    activities: activities.values,
    files,
    projects: Object.fromEntries(
      [...projects].map(([cwd, { key, name, root, remote }]) => [cwd, [key, name, root, remote]]),
    ),
  });
}

const isCount = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0;

const isFiniteNumber = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value);
const isNullable =
  <T>(check: (value: unknown) => value is T) =>
  (value: unknown): value is T | null =>
    value === null || check(value);
const isNullableKey = isNullable((value): value is string => typeof value === "string");
const isNullableCost = isNullable(isFiniteNumber);
const at = <T>(table: readonly T[], index: unknown): T | undefined =>
  isCount(index) ? table[index] : undefined;

/** The interned strings rows point into. */
interface NameTables {
  readonly models: readonly string[];
  readonly sessions: readonly string[];
  readonly paths: readonly string[];
  readonly activities: readonly string[];
}

const nullableAt = <T>(table: readonly T[], index: unknown): T | null | undefined =>
  index === null ? null : at(table, index);

/** Interned names a row points at; undefined when an index is out of range. */
function rowNames(row: readonly unknown[], { models, sessions, paths }: NameTables) {
  return {
    model: at(models, row[1]),
    rateModel: nullableAt(models, row[11]),
    speed: at(SPEEDS, row[10]),
    cwd: nullableAt(paths, row[14]),
    parentSessionId: nullableAt(sessions, row[15]),
  };
}

const RECORD_FIELDS = 16;

function isRecordRow(row: readonly unknown[]): boolean {
  const [timestampMs, , , uncached, cached, creation, output, reasoning, key, cost, , , oneHour, calls] =
    row;
  const counts = [uncached, cached, creation, output, reasoning, oneHour, calls];
  return (
    isFiniteNumber(timestampMs) &&
    counts.every(isCount) &&
    isNullableKey(key) &&
    isNullableCost(cost)
  );
}

function optionalFields(oneHour: number, calls: number) {
  return {
    ...(oneHour > 0 ? { cacheCreation1hTokens: oneHour } : {}),
    ...(calls > 1 ? { modelCalls: calls } : {}),
  };
}

function decodeRecord(row: unknown, provider: UsageProvider, tables: NameTables): UsageRecord | null {
  if (!Array.isArray(row) || row.length !== RECORD_FIELDS || !isRecordRow(row)) return null;
  const { model, rateModel, speed, cwd, parentSessionId } = rowNames(row, tables);
  if (model === undefined || speed === undefined || rateModel === undefined) return null;
  if (cwd === undefined || parentSessionId === undefined) return null;
  const [
    timestampMs,
    ,
    session,
    uncachedInputTokens,
    cachedInputTokens,
    cacheCreationTokens,
    outputTokens,
    reasoningTokens,
    dedupeKey,
    reportedCostUsd,
    ,
    ,
    oneHour,
    calls,
  ] = row;
  return {
    provider,
    timestampMs,
    model,
    ...(rateModel === null ? {} : { rateModel }),
    sessionId: at(tables.sessions, session) ?? "",
    ...(cwd === null ? {} : { cwd }),
    ...(parentSessionId === null ? {} : { parentSessionId }),
    totals: {
      uncachedInputTokens,
      cachedInputTokens,
      cacheCreationTokens,
      outputTokens,
      reasoningTokens,
    },
    ...optionalFields(oneHour, calls),
    reportedCostUsd,
    speed,
    dedupeKey,
  };
}

function decodeRecords(
  rows: unknown,
  provider: UsageProvider,
  tables: NameTables,
): UsageRecord[] | null {
  if (!Array.isArray(rows)) return null;
  const records: UsageRecord[] = [];
  for (const row of rows) {
    const record = decodeRecord(row, provider, tables);
    // Reject the whole entry: a partial survivor would look warm and hide usage until the file changes.
    if (record === null) return null;
    records.push(record);
  }
  return records;
}

function isPosition(entry: Partial<SerializedFile>): boolean {
  // Position fields feed byte offsets and a Buffer allocation in the reader.
  return (
    isCount(entry.o) &&
    isCount(entry.gl) &&
    entry.gl <= GUARD_LENGTH &&
    entry.gl <= entry.o &&
    typeof entry.gh === "number" &&
    Number.isFinite(entry.gh)
  );
}

// A corrupt state would attach appended usage to the wrong model or replay fork copies.
const isValidState = (format: TranscriptFormat<unknown>, state: unknown) =>
  state === null || format.state?.isValid(state) === true;

const isStringTable = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((item) => typeof item === "string");

const isDated = (value: unknown): value is number[] =>
  Array.isArray(value) && value.every(Number.isFinite);

/** The entry's own fields; null when any of them is missing or out of range. */
function entryHeader(
  raw: unknown,
  formats: ReadonlyMap<UsageProvider, TranscriptFormat<unknown>>,
  legacyV4: boolean,
) {
  if (typeof raw !== "object" || raw === null) return null;
  const entry = raw as Partial<SerializedFile>;
  const format = formats.get(entry.p as UsageProvider);
  const valid =
    format !== undefined &&
    isFiniteNumber(entry.s) &&
    isFiniteNumber(entry.m) &&
    isPosition(entry) &&
    (legacyV4 || isValidState(format, entry.cs)) &&
    isDated(entry.mt);
  return valid ? { entry: entry as SerializedFile, format } : null;
}

const LEGACY_ACTIVITY_FIELDS = 11;
const ACTIVITY_FIELDS = 13;

function decodeActivity(
  row: unknown,
  provider: UsageProvider,
  tables: NameTables,
): { readonly record: ActivityRecord; readonly legacy: boolean } | null {
  if (!Array.isArray(row) || (row.length !== ACTIVITY_FIELDS && row.length !== LEGACY_ACTIVITY_FIELDS)) {
    return null;
  }
  const legacy = row.length === LEGACY_ACTIVITY_FIELDS;
  const [
    timestampMs,
    session,
    kindIndex,
    namespaceIndex,
    nameIndex,
    calls,
    errors,
    durationMs,
    dedupeKey,
    pathIndex,
    parentSessionIndex,
    estInputTokens = null,
    estOutputTokens = null,
  ] = row;
  const kind = at(ACTIVITY_KINDS, kindIndex);
  const namespace = nullableAt(tables.activities, namespaceIndex);
  const name = at(tables.activities, nameIndex);
  const cwd = nullableAt(tables.paths, pathIndex);
  const parentSessionId = nullableAt(tables.sessions, parentSessionIndex);
  if (
    !isFiniteNumber(timestampMs) ||
    kind === undefined ||
    namespace === undefined ||
    name === undefined ||
    !isCount(calls) ||
    !isCount(errors) ||
    !(durationMs === null || isCount(durationMs)) ||
    !isNullableKey(dedupeKey) ||
    cwd === undefined ||
    parentSessionId === undefined ||
    !(estInputTokens === null || isCount(estInputTokens)) ||
    !(estOutputTokens === null || isCount(estOutputTokens))
  ) {
    return null;
  }
  return {
    legacy,
    record: {
      provider,
      timestampMs,
      sessionId: at(tables.sessions, session) ?? "",
      ...(cwd === null ? {} : { cwd }),
      ...(parentSessionId === null ? {} : { parentSessionId }),
      kind,
      ...(namespace === null ? {} : { namespace }),
      name,
      calls,
      errors,
      ...(durationMs === null ? {} : { durationMs }),
      ...(estInputTokens === null ? {} : { estInputTokens }),
      ...(estOutputTokens === null ? {} : { estOutputTokens }),
      dedupeKey,
    },
  };
}

function decodeActivities(
  rows: unknown,
  provider: UsageProvider,
  tables: NameTables,
): { readonly records: ActivityRecord[]; readonly hasLegacy: boolean } | null {
  if (rows === undefined) return { records: [], hasLegacy: false };
  if (!Array.isArray(rows)) return null;
  const records: ActivityRecord[] = [];
  let hasLegacy = false;
  for (const row of rows) {
    const decoded = decodeActivity(row, provider, tables);
    if (decoded === null) return null;
    if (decoded.legacy) hasLegacy = true;
    records.push(decoded.record);
  }
  return { records, hasLegacy };
}

function decodeFile(
  raw: unknown,
  formats: ReadonlyMap<UsageProvider, TranscriptFormat<unknown>>,
  tables: NameTables,
  legacyV4: boolean,
): CachedFile | null {
  const header = entryHeader(raw, formats, legacyV4);
  if (header === null) return null;
  const { entry, format } = header;
  const records = decodeRecords(entry.r, format.provider, tables);
  const tailRecords = decodeRecords(entry.t, format.provider, tables);
  const decodedActivities = legacyV4
    ? { records: [], hasLegacy: false }
    : decodeActivities(entry.a, format.provider, tables);
  const decodedTailActivities = legacyV4
    ? { records: [], hasLegacy: false }
    : decodeActivities(entry.ta, format.provider, tables);
  if (
    records === null ||
    tailRecords === null ||
    decodedActivities === null ||
    decodedTailActivities === null
  ) {
    return null;
  }
  const activities = decodedActivities.records;
  const tailActivities = decodedTailActivities.records;
  const needsActivityBackfill =
    legacyV4 || entry.nb === 1 || decodedActivities.hasLegacy || decodedTailActivities.hasLegacy;
  return {
    size: entry.s,
    mtimeMs: entry.m,
    provider: format.provider,
    records,
    tailRecords,
    ...(activities.length > 0 ? { activities } : {}),
    ...(tailActivities.length > 0 ? { tailActivities } : {}),
    ...(needsActivityBackfill ? { needsActivityBackfill: true } : {}),
    malformedRecords: entry.mt,
    position: {
      resumeOffset: entry.o,
      guardLength: entry.gl,
      guardHash: entry.gh,
      state: isValidState(format, entry.cs) ? entry.cs : null,
    },
  };
}

function decodeProject(row: unknown): ProjectInfo | null {
  if (!Array.isArray(row) || row.length !== 4) return null;
  const [key, name, root, remote] = row;
  if (typeof key !== "string" || typeof name !== "string") return null;
  if (typeof root !== "string" || !isNullableKey(remote)) return null;
  return {
    key: sanitizeProjectKey(key),
    name,
    root,
    remote: remote === null ? null : sanitizeGitRemoteUrl(remote),
  };
}

function decodeProjects(raw: unknown): ProjectMemory {
  const projects: ProjectMemory = new Map();
  if (typeof raw !== "object" || raw === null) return projects;
  for (const [cwd, row] of Object.entries(raw)) {
    const project = decodeProject(row);
    if (project !== null) projects.set(cwd, project);
  }
  return projects;
}

/** Unreadable or foreign documents decode to an empty cache; bad entries are dropped one by one. */
export function decodeScanCache(
  text: string,
  formats: ReadonlyMap<UsageProvider, TranscriptFormat<unknown>>,
): ScanState {
  const cache: ScanCache = new Map();
  const empty = { files: cache, projects: new Map() };
  let document: unknown;
  try {
    document = JSON.parse(text);
  } catch {
    return empty;
  }
  const root = (typeof document === "object" && document !== null ? document : {}) as Record<
    string,
    unknown
  >;
  const { version, models, sessions, paths, activities, files, projects } = root;
  const legacyV4 = version === LEGACY_SCAN_CACHE_VERSION;
  if (
    (!legacyV4 && version !== SCAN_CACHE_VERSION) ||
    typeof files !== "object" ||
    files === null
  ) {
    return empty;
  }
  if (!isStringTable(models) || !isStringTable(sessions) || !isStringTable(paths)) return empty;
  if (!legacyV4 && !isStringTable(activities)) return empty;
  const tables: NameTables = {
    models,
    sessions,
    paths,
    activities: legacyV4 ? [] : (activities as string[]),
  };
  for (const [path, raw] of Object.entries(files)) {
    const entry = decodeFile(raw, formats, tables, legacyV4);
    if (entry !== null) cache.set(path, entry);
  }
  return { files: cache, projects: decodeProjects(projects) };
}

/** Pass only newline-terminated records: an unterminated tail can still change. */
export function dedupeWithinFile(records: readonly UsageRecord[]): readonly UsageRecord[] {
  const kept: UsageRecord[] = [];
  const firstIndex = new Map<string, number>();
  for (const record of records) {
    if (record.dedupeKey !== null) {
      const index = firstIndex.get(record.dedupeKey);
      if (index !== undefined) {
        kept[index] = mergeUsageCopies(kept[index]!, record);
        continue;
      }
      firstIndex.set(record.dedupeKey, kept.length);
    }
    kept.push(record);
  }
  return kept;
}
