// Ported from T3 Code (MIT, Copyright (c) 2026 T3 Tools Inc.)
// Source: apps/server/src/usage/usageScanCache.ts, with a smaller file format of its own.
import type { TokenTotals, UsageProvider } from "../../shared/contracts/usage.js";
import { ACTIVITY_KINDS, type ActivityRecord } from "./activity.js";
import { keepReadable, unreadable } from "./cacheFile.js";
import { sanitizeGitRemoteUrl, sanitizeProjectKey } from "./gitRemote.js";
import type { ProjectMemory } from "./projectResolver.js";
import type { ProjectInfo } from "./projectRoots.js";
import {
  absentOr,
  asObject,
  isCount,
  isString,
  listOf,
  nullOr,
  parseObject,
  shapeOf,
} from "../json.js";
import { SPEEDS, tokenTotals, type TranscriptFormat, type UsageRecord } from "./records.js";
import { GUARD_LENGTH, type TranscriptParse } from "./transcripts.js";

const SCAN_CACHE_VERSION = 5;
const LEGACY_SCAN_CACHE_VERSION = 4;
export const SCAN_CACHE_FILE_NAME = `scan-cache-v${SCAN_CACHE_VERSION}.json`;
export const PREVIOUS_SCAN_CACHE_FILE_NAME = `scan-cache-v${LEGACY_SCAN_CACHE_VERSION}.json`;

/** One transcript's parse, keyed in the cache by its path. */
export interface CachedFile extends TranscriptParse {
  readonly size: number;
  readonly mtimeMs: number;
  readonly provider: UsageProvider;
  /** True for entries migrated from v4 whose live files still need a one-time activity backfill. */
  readonly needsActivityBackfill?: boolean;
}

export type ScanCache = Map<string, CachedFile>;

/** The saved document: transcript parses, and the project each working folder had when first seen. */
export interface ScanState {
  readonly files: ScanCache;
  readonly projects: ProjectMemory;
}

/** The strings rows point into. */
interface NameTables {
  readonly models: string[];
  readonly sessions: string[];
  readonly paths: string[];
  readonly activities: string[];
}

/** Gives a string its place in `table`, which grows as new ones come; null when absent. */
function placeIn(table: string[]) {
  const places = new Map<string, number>();
  return (name: string | undefined): number | null => {
    if (name === undefined) return null;
    let place = places.get(name);
    if (place === undefined) places.set(name, (place = table.push(name) - 1));
    return place;
  };
}

export function encodeScanCache(cache: ScanCache, projects: ProjectMemory = new Map()): string {
  const names: NameTables = { models: [], sessions: [], paths: [], activities: [] };
  const model = placeIn(names.models);
  const session = placeIn(names.sessions);
  const path = placeIn(names.paths);
  const activity = placeIn(names.activities);
  const usageRow = (record: UsageRecord) => [
    record.timestampMs,
    model(record.model),
    session(record.sessionId),
    record.totals.uncachedInputTokens,
    record.totals.cachedInputTokens,
    record.totals.cacheCreationTokens,
    record.totals.outputTokens,
    record.totals.reasoningTokens,
    record.dedupeKey,
    record.reportedCostUsd,
    SPEEDS.indexOf(record.speed),
    model(record.rateModel),
    record.cacheCreation1hTokens ?? 0,
    record.modelCalls ?? 1,
    path(record.cwd),
    session(record.parentSessionId),
  ];
  const activityRow = (record: ActivityRecord) => [
    record.timestampMs,
    session(record.sessionId),
    ACTIVITY_KINDS.indexOf(record.kind),
    activity(record.namespace),
    activity(record.name),
    record.calls,
    record.errors,
    record.durationMs ?? null,
    record.dedupeKey,
    path(record.cwd),
    session(record.parentSessionId),
    record.estInputTokens ?? null,
    record.estOutputTokens ?? null,
  ];
  const files: Record<string, SavedFile> = {};
  for (const [filePath, { activities, tailActivities, position, ...entry }] of cache) {
    files[filePath] = {
      s: entry.size,
      m: entry.mtimeMs,
      p: entry.provider,
      r: entry.records.map(usageRow),
      t: entry.tailRecords.map(usageRow),
      a: activities.length === 0 ? undefined : activities.map(activityRow),
      ta: tailActivities.length === 0 ? undefined : tailActivities.map(activityRow),
      nb: entry.needsActivityBackfill ? 1 : undefined,
      mt: entry.malformedRecords,
      o: position.resumeOffset,
      gl: position.guardLength,
      gh: position.guardHash,
      cs: position.state,
    };
  }
  return JSON.stringify({
    version: SCAN_CACHE_VERSION,
    ...names,
    files,
    projects: Object.fromEntries(
      [...projects].map(([cwd, { key, name, root, remote }]) => [cwd, [key, name, root, remote]]),
    ),
  });
}

/** Reads a saved row cell by cell, and throws on a value the encoder could not have written. */
class RowReader {
  readonly #row: readonly unknown[];
  #place = 0;

  constructor(row: unknown, width: number) {
    this.#row = Array.isArray(row) && row.length === width ? row : unreadable();
  }

  next<T>(isValid: (value: unknown) => boolean): T {
    const value = this.#row[this.#place++];
    return isValid(value) ? (value as T) : unreadable();
  }

  /** The string a cell points at, or undefined when it was saved as absent. */
  nameIn<T extends string>(table: readonly T[]): T | undefined {
    const place = this.next<number | null>(isCountOrNull);
    return place === null ? undefined : (table[place] ?? unreadable());
  }
}

const isCountOrNull = nullOr(isCount);
const isTextOrNull = nullOr(isString);
const isFiniteOrNull = nullOr(Number.isFinite);

const USAGE_COLUMNS = 16;
const usageReader =
  ({ models, sessions, paths }: NameTables, provider: UsageProvider) =>
  (row: unknown): UsageRecord => {
    const cells = new RowReader(row, USAGE_COLUMNS);
    return {
      provider,
      timestampMs: cells.next(Number.isFinite),
      model: cells.nameIn(models) ?? unreadable(),
      sessionId: cells.nameIn(sessions) ?? unreadable(),
      totals: tokenTotals(() => cells.next(isCount)),
      dedupeKey: cells.next(isTextOrNull),
      reportedCostUsd: cells.next(isFiniteOrNull),
      speed: cells.nameIn(SPEEDS) ?? unreadable(),
      rateModel: cells.nameIn(models),
      cacheCreation1hTokens: cells.next(isCount),
      modelCalls: cells.next(isCount),
      cwd: cells.nameIn(paths),
      parentSessionId: cells.nameIn(sessions),
    };
  };

const ACTIVITY_COLUMNS = 13;
/** Activity rows once had no token estimates. */
const LEGACY_ACTIVITY_COLUMNS = 11;
const isLegacyActivity = (row: unknown): row is unknown[] =>
  Array.isArray(row) && row.length === LEGACY_ACTIVITY_COLUMNS;

const activityReader =
  ({ sessions, paths, activities }: NameTables, provider: UsageProvider) =>
  (row: unknown): ActivityRecord => {
    const cells = new RowReader(
      isLegacyActivity(row) ? [...row, null, null] : row,
      ACTIVITY_COLUMNS,
    );
    const optionalCount = () => cells.next<number | null>(isCountOrNull) ?? undefined;
    return {
      provider,
      timestampMs: cells.next(Number.isFinite),
      sessionId: cells.nameIn(sessions) ?? unreadable(),
      kind: cells.nameIn(ACTIVITY_KINDS) ?? unreadable(),
      namespace: cells.nameIn(activities),
      name: cells.nameIn(activities) ?? unreadable(),
      calls: cells.next(isCount),
      errors: cells.next(isCount),
      durationMs: optionalCount(),
      dedupeKey: cells.next(isTextOrNull),
      cwd: cells.nameIn(paths),
      parentSessionId: cells.nameIn(sessions),
      estInputTokens: optionalCount(),
      estOutputTokens: optionalCount(),
    };
  };

function readProject(row: unknown): ProjectInfo {
  const cells = new RowReader(row, 4);
  const key = sanitizeProjectKey(cells.next(isString));
  const name = cells.next<string>(isString);
  const root = cells.next<string>(isString);
  const remote = cells.next<string | null>(isTextOrNull);
  return { key, name, root, remote: remote === null ? null : sanitizeGitRemoteUrl(remote) };
}

interface SavedFile {
  readonly s: number;
  readonly m: number;
  readonly p: UsageProvider;
  readonly r: readonly unknown[];
  readonly t: readonly unknown[];
  readonly a?: readonly unknown[];
  readonly ta?: readonly unknown[];
  readonly nb?: unknown;
  readonly mt: readonly number[];
  readonly o: number;
  readonly gl: number;
  readonly gh: number;
  readonly cs: unknown;
}

const isSavedFile = shapeOf<SavedFile>({
  s: Number.isFinite,
  m: Number.isFinite,
  p: isString,
  r: Array.isArray,
  t: Array.isArray,
  a: absentOr(Array.isArray),
  ta: absentOr(Array.isArray),
  nb: () => true,
  mt: listOf(Number.isFinite),
  o: isCount,
  gl: isCount,
  gh: Number.isFinite,
  cs: () => true,
});

const isNameTables = shapeOf<NameTables>({
  models: listOf(isString),
  sessions: listOf(isString),
  paths: listOf(isString),
  activities: listOf(isString),
});

/** Unreadable or foreign documents decode to an empty cache; bad entries are dropped one by one. */
export function decodeScanCache(
  text: string,
  formats: ReadonlyMap<UsageProvider, TranscriptFormat<unknown>>,
): ScanState {
  const document = parseObject(text);
  const legacyV4 = document?.["version"] === LEGACY_SCAN_CACHE_VERSION;
  const names: unknown = legacyV4 ? { ...document, activities: [] } : document;
  if ((!legacyV4 && document?.["version"] !== SCAN_CACHE_VERSION) || !isNameTables(names)) {
    return { files: new Map(), projects: new Map() };
  }
  const readFile = (saved: unknown): CachedFile => {
    if (!isSavedFile(saved)) return unreadable();
    const { p: provider, a = [], ta = [], o: resumeOffset, gl: guardLength, cs } = saved;
    const format = formats.get(provider);
    // The position feeds byte offsets and a Buffer allocation in the reader.
    if (format === undefined || guardLength > Math.min(GUARD_LENGTH, resumeOffset)) {
      return unreadable();
    }
    // A corrupt state would attach appended usage to the wrong model or replay fork copies.
    const validState = cs === null || format.isState(cs);
    if (!validState && !legacyV4) return unreadable();
    const usage = usageReader(names, provider);
    const activity = activityReader(names, provider);
    return {
      size: saved.s,
      mtimeMs: saved.m,
      provider,
      records: saved.r.map(usage),
      tailRecords: saved.t.map(usage),
      activities: legacyV4 ? [] : a.map(activity),
      tailActivities: legacyV4 ? [] : ta.map(activity),
      needsActivityBackfill: legacyV4 || saved.nb === 1 || [...a, ...ta].some(isLegacyActivity),
      malformedRecords: saved.mt,
      position: { resumeOffset, guardLength, guardHash: saved.gh, state: validState ? cs : null },
    };
  };

  return {
    files: keepReadable(document?.["files"], readFile),
    projects: keepReadable(document?.["projects"], readProject),
  };
}
