// Ported from T3 Code (MIT, Copyright (c) 2026 T3 Tools Inc.)
// Source: the transcript scan in apps/server/src/usage/UsageService.ts.
import * as NodeFS from "node:fs/promises";
import * as NodePath from "node:path";

import type { UsageProvider } from "../../shared/contracts/usage.js";
import { dedupeActivityWithinFile, type ActivityRecord } from "./activity.js";
import type { TranscriptFormat, UsageRecord } from "./records.js";
import { dedupeWithinFile, type CachedFile, type ScanCache } from "./scanCache.js";
import { listTranscriptFiles, readTranscriptRecords, type TranscriptFile } from "./transcripts.js";

const TRANSCRIPT_READ_CONCURRENCY = 4;

export interface ScannedFile {
  readonly path: string;
  readonly records: readonly UsageRecord[];
  readonly activities?: readonly ActivityRecord[];
  readonly malformedRecords: readonly number[];
}

/** One source directory's files, in the order their records should aggregate. */
export interface ScannedDir {
  readonly provider: UsageProvider;
  readonly dir: string;
  /** Null when the directory does not exist and nothing from it is saved. */
  readonly files: readonly ScannedFile[] | null;
  readonly unreadPaths: number;
  readonly storeSessionNames?: readonly string[];
}

export function isWithinDirectory(filePath: string, dir: string): boolean {
  const relative = NodePath.relative(dir, filePath);
  return (
    relative !== ".." && !relative.startsWith(`..${NodePath.sep}`) && !NodePath.isAbsolute(relative)
  );
}

export async function exists(path: string): Promise<boolean> {
  return NodeFS.stat(path).then(
    () => true,
    () => false,
  );
}

async function mapLimit<T, R>(
  items: readonly T[],
  limit: number,
  run: (item: T) => Promise<R>,
): Promise<R[]> {
  const results: R[] = Array.from({ length: items.length });
  const queue = items.entries();
  const worker = async () => {
    for (const [index, item] of queue) results[index] = await run(item);
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

const savedRecords = (entry: CachedFile) => [...entry.records, ...entry.tailRecords];
const savedActivities = (entry: CachedFile) => [
  ...(entry.activities ?? []),
  ...(entry.tailActivities ?? []),
];

interface FileRead extends ScannedFile {
  readonly failed: boolean;
}

/** Reads one transcript through the cache: unchanged files reuse it, grown files resume. */
async function readFileRecords(
  cache: ScanCache,
  file: TranscriptFile,
  format: TranscriptFormat<unknown>,
  refresh: boolean,
): Promise<FileRead> {
  const saved = cache.get(file.path);
  // Provider is part of the identity: another parser's read must not be reused.
  // Entries migrated from v4 re-read live files once to backfill activity while keeping deleted files intact.
  const cached =
    saved?.provider === format.provider && !refresh && !saved.needsActivityBackfill
      ? saved
      : undefined;
  if (cached !== undefined && cached.size === file.size && cached.mtimeMs === file.mtimeMs) {
    const activities = savedActivities(cached);
    return {
      path: file.path,
      records: savedRecords(cached),
      ...(activities.length > 0 ? { activities } : {}),
      malformedRecords: cached.malformedRecords,
      failed: false,
    };
  }
  // Only a strictly grown file may resume; same size with a new mtime means rewritten content.
  const resumeFrom = cached !== undefined && file.size > cached.size ? cached.position : undefined;
  const parsed = await readTranscriptRecords(file.path, format, resumeFrom);
  // A read failure is not an empty transcript: caching it would drop the file's usage until it changes.
  if (parsed === null) {
    const kept = saved?.provider === format.provider ? saved : undefined;
    const activities = kept === undefined ? [] : savedActivities(kept);
    return {
      path: file.path,
      records: kept === undefined ? [] : savedRecords(kept),
      ...(activities.length > 0 ? { activities } : {}),
      malformedRecords: kept?.malformedRecords ?? [],
      failed: true,
    };
  }
  const records = dedupeWithinFile([
    ...(parsed.resumed && cached ? cached.records : []),
    ...parsed.records,
  ]);
  const activities = dedupeActivityWithinFile([
    ...(parsed.resumed && cached ? (cached.activities ?? []) : []),
    ...parsed.activities,
  ]);
  const allActivities = [...activities, ...parsed.tailActivities];
  cache.set(file.path, {
    size: file.size,
    mtimeMs: file.mtimeMs,
    provider: format.provider,
    records,
    tailRecords: parsed.tailRecords,
    ...(activities.length > 0 ? { activities } : {}),
    ...(parsed.tailActivities.length > 0 ? { tailActivities: parsed.tailActivities } : {}),
    malformedRecords: parsed.malformedRecords,
    position: parsed.position,
  });
  return {
    path: file.path,
    records: [...records, ...parsed.tailRecords],
    ...(allActivities.length > 0 ? { activities: allActivities } : {}),
    malformedRecords: parsed.malformedRecords,
    failed: false,
  };
}

/** Saved parses of files under `dir` that the walk did not list: deleted or moved transcripts. */
function retainedFiles(
  cache: ScanCache,
  provider: UsageProvider,
  dir: string,
  windowStartMs: number,
  live: ReadonlySet<string>,
): ScannedFile[] {
  const retained: ScannedFile[] = [];
  for (const [path, entry] of cache) {
    if (entry.provider !== provider || entry.mtimeMs < windowStartMs || live.has(path)) continue;
    if (!isWithinDirectory(path, dir)) continue;
    const activities = savedActivities(entry);
    retained.push({
      path,
      records: savedRecords(entry),
      ...(activities.length > 0 ? { activities } : {}),
      malformedRecords: entry.malformedRecords,
    });
  }
  return retained;
}

function transcriptSessionNames(walked: readonly string[], fileName: string | undefined): string[] {
  // Grok and Muse use the same file name in every session directory.
  if (fileName !== undefined)
    return walked.map((path) => NodePath.basename(NodePath.dirname(path)));
  return walked.map((path) => NodePath.basename(path).replace(/\.jsonl\.zst$/, ".jsonl"));
}

export type TranscriptFileLister = (
  root: string,
  sinceMs: number,
  fileName?: string,
) => Promise<{
  readonly files: readonly TranscriptFile[];
  readonly walked: readonly string[];
  readonly failedPaths: number;
}>;

export async function scanTranscriptDir(
  cache: ScanCache,
  format: TranscriptFormat<unknown>,
  dir: string,
  windowStartMs: number,
  refresh: boolean,
  listFiles: TranscriptFileLister = listTranscriptFiles,
): Promise<ScannedDir> {
  const provider = format.provider;
  // Saved usage of deleted transcripts still counts, even when their directory is gone.
  if (!(await exists(dir))) {
    const saved = retainedFiles(cache, provider, dir, windowStartMs, new Set());
    return { provider, dir, files: saved.length === 0 ? null : saved, unreadPaths: 0 };
  }
  const { files, walked, failedPaths } = await listFiles(
    dir,
    windowStartMs,
    format.fileName,
  );
  const read = await mapLimit(files, TRANSCRIPT_READ_CONCURRENCY, (file) =>
    readFileRecords(cache, file, format, refresh),
  );
  const live = new Set(files.map((file) => file.path));
  for (const file of read) {
    // A successfully read archive replaces the original's saved records.
    const original = file.path.endsWith(".jsonl.zst") ? file.path.slice(0, -4) : null;
    if (!file.failed && original !== null && !live.has(original)) cache.delete(original);
  }
  return {
    provider,
    dir,
    files: [...read, ...retainedFiles(cache, provider, dir, windowStartMs, live)],
    unreadPaths: failedPaths + read.filter((file) => file.failed).length,
    storeSessionNames: transcriptSessionNames(walked, format.fileName),
  };
}
