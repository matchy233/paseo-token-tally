// Ported from T3 Code (MIT, Copyright (c) 2026 T3 Tools Inc.)
// Source: the transcript scan in apps/server/src/usage/UsageService.ts.
import * as NodePath from "node:path";

import type { UsageProvider } from "../../shared/contracts/usage.js";
import { exists, mapLimit } from "../files.js";
import { mergeActivityCopies, type ActivityRecord } from "./activity.js";
import { dedupeWithinFile, mergeUsageCopies } from "./aggregate.js";
import { isWithinDirectory } from "./projectRoots.js";
import type { TranscriptFormat, UsageRecord } from "./records.js";
import type { CachedFile, ScanCache } from "./scanCache.js";
import { listTranscriptFiles, readTranscriptRecords, type TranscriptFile } from "./transcripts.js";

const TRANSCRIPT_READ_CONCURRENCY = 4;

export interface ScannedFile {
  readonly path: string;
  readonly records: readonly UsageRecord[];
  readonly activities?: readonly ActivityRecord[];
  /** Timestamps of usage records that could not be counted. */
  readonly malformedRecords?: readonly number[];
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

export type TranscriptFileLister = typeof listTranscriptFiles;

const savedFile = (path: string, entry: CachedFile): ScannedFile => ({
  path,
  records: [...entry.records, ...entry.tailRecords],
  activities: [...entry.activities, ...entry.tailActivities],
  malformedRecords: entry.malformedRecords,
});

/** Reads one transcript through the cache: unchanged files reuse it, grown files resume. */
async function readThroughCache(
  cache: ScanCache,
  { path, size, mtimeMs }: TranscriptFile,
  format: TranscriptFormat<unknown>,
  refresh: boolean,
): Promise<ScannedFile & { readonly failed: boolean }> {
  const { provider } = format;
  const saved = cache.get(path);
  // Another provider's read of the same path must not be reused.
  const own = saved?.provider === provider ? saved : undefined;
  // Entries migrated from v4 re-read live files once to backfill activity while keeping deleted files intact.
  const cached = refresh || own?.needsActivityBackfill ? undefined : own;
  if (cached?.size === size && cached.mtimeMs === mtimeMs) {
    return { ...savedFile(path, cached), failed: false };
  }
  // Only a strictly grown file may resume; same size with a new mtime means rewritten content.
  const resumeFrom = cached !== undefined && size > cached.size ? cached.position : undefined;
  const read = await readTranscriptRecords(path, format, resumeFrom);
  // A read failure is not an empty transcript: caching it would drop the file's usage until it changes.
  if (read === null) {
    const kept = own === undefined ? { path, records: [] } : savedFile(path, own);
    return { ...kept, failed: true };
  }
  const { resumed, ...parse } = read;
  const before = resumed ? cached : undefined;
  const entry: CachedFile = {
    ...parse,
    size,
    mtimeMs,
    provider,
    records: dedupeWithinFile([...(before?.records ?? []), ...parse.records], mergeUsageCopies),
    activities: dedupeWithinFile(
      [...(before?.activities ?? []), ...parse.activities],
      mergeActivityCopies,
    ),
  };
  cache.set(path, entry);
  return { ...savedFile(path, entry), failed: false };
}

export async function scanTranscriptDir(
  cache: ScanCache,
  format: TranscriptFormat<unknown>,
  dir: string,
  windowStartMs: number,
  refresh: boolean,
  listFiles: TranscriptFileLister = listTranscriptFiles,
): Promise<ScannedDir> {
  const { provider, fileName } = format;
  // Saved parses of files under `dir` that the walk did not list: deleted or moved transcripts.
  const retained = (live: ReadonlySet<string>) =>
    [...cache]
      .filter(
        ([path, entry]) =>
          entry.provider === provider &&
          entry.mtimeMs >= windowStartMs &&
          !live.has(path) &&
          isWithinDirectory(path, dir),
      )
      .map(([path, entry]) => savedFile(path, entry));

  // Saved usage of deleted transcripts still counts, even when their directory is gone.
  if (!(await exists(dir))) {
    const files = retained(new Set());
    return { provider, dir, files: files.length === 0 ? null : files, unreadPaths: 0 };
  }
  const { files, walked, failedPaths } = await listFiles(dir, windowStartMs, fileName);
  const read = await mapLimit(files, TRANSCRIPT_READ_CONCURRENCY, (file) =>
    readThroughCache(cache, file, format, refresh),
  );
  const live = new Set(files.map((file) => file.path));
  for (const { path, failed } of read) {
    // A successfully read archive replaces the original's saved records.
    const original = path.slice(0, -".zst".length);
    if (!failed && path.endsWith(".jsonl.zst") && !live.has(original)) cache.delete(original);
  }
  return {
    provider,
    dir,
    files: [...read, ...retained(live)],
    unreadPaths: failedPaths + read.filter((file) => file.failed).length,
    // Grok and Muse use the same file name in every session directory.
    storeSessionNames: walked.map((path) =>
      fileName === undefined
        ? NodePath.basename(path, ".zst")
        : NodePath.basename(NodePath.dirname(path)),
    ),
  };
}
