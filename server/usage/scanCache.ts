// Ported from T3 Code (MIT, Copyright (c) 2026 T3 Tools Inc.)
// Source: apps/server/src/usage/usageScanCache.ts, with a smaller file format of its own.
import type { UsageProvider } from "../../shared/usage.js";
import { mergeUsageCopies } from "./aggregate.js";
import type { TranscriptFormat, UsageRecord, UsageSpeed } from "./records.js";
import { GUARD_LENGTH, type TranscriptParsePosition } from "./transcripts.js";

const SCAN_CACHE_VERSION = 2;
export const SCAN_CACHE_FILE_NAME = `scan-cache-v${SCAN_CACHE_VERSION}.json`;

/** One transcript's parse, keyed in the cache by its path. */
export interface CachedFile {
  readonly size: number;
  readonly mtimeMs: number;
  readonly provider: UsageProvider;
  readonly records: readonly UsageRecord[];
  /** Unterminated tail records stay separate because incremental parsing rereads them. */
  readonly tailRecords: readonly UsageRecord[];
  readonly malformedRecords: readonly number[];
  readonly position: TranscriptParsePosition;
}

export type ScanCache = Map<string, CachedFile>;

const SPEEDS: readonly UsageSpeed[] = ["standard", "fast", "ultrafast"];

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
];

interface SerializedFile {
  readonly s: number;
  readonly m: number;
  readonly p: UsageProvider;
  readonly r: readonly SerializedRecord[];
  readonly t: readonly SerializedRecord[];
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

export function encodeScanCache(cache: ScanCache): string {
  const models = new Interner();
  const sessions = new Interner();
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
  ];
  const files: Record<string, SerializedFile> = {};
  for (const [path, entry] of cache) {
    files[path] = {
      s: entry.size,
      m: entry.mtimeMs,
      p: entry.provider,
      r: entry.records.map(encodeRecord),
      t: entry.tailRecords.map(encodeRecord),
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
    files,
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

/** Interned names a row points at; undefined when an index is out of range. */
function rowNames(row: readonly unknown[], models: readonly string[]) {
  const rateModel = row[11] === null ? null : at(models, row[11]);
  return { model: at(models, row[1]), rateModel, speed: at(SPEEDS, row[10]) };
}

const RECORD_FIELDS = 14;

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

function decodeRecord(
  row: unknown,
  provider: UsageProvider,
  models: readonly string[],
  sessions: readonly string[],
): UsageRecord | null {
  if (!Array.isArray(row) || row.length !== RECORD_FIELDS || !isRecordRow(row)) return null;
  const { model, rateModel, speed } = rowNames(row, models);
  if (model === undefined || speed === undefined || rateModel === undefined) return null;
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
    sessionId: at(sessions, session) ?? "",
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
  models: readonly string[],
  sessions: readonly string[],
): UsageRecord[] | null {
  if (!Array.isArray(rows)) return null;
  const records: UsageRecord[] = [];
  for (const row of rows) {
    const record = decodeRecord(row, provider, models, sessions);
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

const isDated = (value: unknown): value is number[] =>
  Array.isArray(value) && value.every(Number.isFinite);

/** The entry's own fields; null when any of them is missing or out of range. */
function entryHeader(raw: unknown, formats: ReadonlyMap<UsageProvider, TranscriptFormat<unknown>>) {
  if (typeof raw !== "object" || raw === null) return null;
  const entry = raw as Partial<SerializedFile>;
  const format = formats.get(entry.p as UsageProvider);
  const valid =
    format !== undefined &&
    isFiniteNumber(entry.s) &&
    isFiniteNumber(entry.m) &&
    isPosition(entry) &&
    isValidState(format, entry.cs) &&
    isDated(entry.mt);
  return valid ? { entry: entry as SerializedFile, format } : null;
}

function decodeFile(
  raw: unknown,
  formats: ReadonlyMap<UsageProvider, TranscriptFormat<unknown>>,
  models: readonly string[],
  sessions: readonly string[],
): CachedFile | null {
  const header = entryHeader(raw, formats);
  if (header === null) return null;
  const { entry, format } = header;
  const records = decodeRecords(entry.r, format.provider, models, sessions);
  const tailRecords = decodeRecords(entry.t, format.provider, models, sessions);
  if (records === null || tailRecords === null) return null;
  return {
    size: entry.s,
    mtimeMs: entry.m,
    provider: format.provider,
    records,
    tailRecords,
    malformedRecords: entry.mt,
    position: {
      resumeOffset: entry.o,
      guardLength: entry.gl,
      guardHash: entry.gh,
      state: entry.cs,
    },
  };
}

/** Unreadable or foreign documents decode to an empty cache; bad entries are dropped one by one. */
export function decodeScanCache(
  text: string,
  formats: ReadonlyMap<UsageProvider, TranscriptFormat<unknown>>,
): ScanCache {
  const cache: ScanCache = new Map();
  let document: unknown;
  try {
    document = JSON.parse(text);
  } catch {
    return cache;
  }
  const root = (typeof document === "object" && document !== null ? document : {}) as Record<
    string,
    unknown
  >;
  const { version, models, sessions, files } = root;
  if (version !== SCAN_CACHE_VERSION || typeof files !== "object" || files === null) return cache;
  if (!Array.isArray(models) || !models.every((value) => typeof value === "string")) return cache;
  if (!Array.isArray(sessions) || !sessions.every((value) => typeof value === "string"))
    return cache;
  for (const [path, raw] of Object.entries(files)) {
    const entry = decodeFile(raw, formats, models, sessions);
    if (entry !== null) cache.set(path, entry);
  }
  return cache;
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
