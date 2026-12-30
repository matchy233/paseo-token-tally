// Ported from T3 Code (MIT, Copyright (c) 2026 T3 Tools Inc.)
// Source: apps/server/src/usage/usageTranscriptReader.ts. T3 streams lines over 8 MB through a
// field-selecting JSON reader; this port parses every line whole, which gives the same records.
import * as NodeFS from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeZlib from "node:zlib";

import { errorCode, isDirectory, mapLimit, statFile } from "../files.js";
import type { ActivityRecord } from "./activity.js";
import { parseObject } from "../json.js";
import { type LineRecords, type TranscriptFormat, type UsageRecord } from "./records.js";

export interface TranscriptFile {
  readonly path: string;
  readonly size: number;
  readonly mtimeMs: number;
}

export interface TranscriptListing {
  readonly files: readonly TranscriptFile[];
  /** Every transcript path, whatever its mtime. */
  readonly walked: readonly string[];
  readonly failedPaths: number;
}

/** Resume only if bytes before resumeOffset match the guard hash; rewritten files would corrupt totals. */
export interface TranscriptParsePosition {
  readonly resumeOffset: number;
  readonly guardLength: number;
  readonly guardHash: number;
  /** The format's state after the last complete line. */
  readonly state: unknown;
}

export interface TranscriptParse<Row = UsageRecord> {
  readonly records: readonly Row[];
  /** Unterminated tail records stay outside records/position so the next scan rereads them. */
  readonly tailRecords: readonly Row[];
  readonly activities: readonly ActivityRecord[];
  readonly tailActivities: readonly ActivityRecord[];
  readonly malformedRecords: readonly number[];
  readonly position: TranscriptParsePosition;
}

export const GUARD_LENGTH = 64;
// V8 allocates a string above 128 KB as a large object, which raised peak memory by 6%.
const READ_CHUNK_BYTES = 120 * 1024;
const NEWLINE = 0x0a;
const STAT_CONCURRENCY = 32;
const WALK_CONCURRENCY = 16;

/** Transcript paths below `root` in no fixed order; a linked folder is walked once, by real path. */
async function walkTranscripts(root: string, fileName: string | undefined) {
  const paths: string[] = [];
  const walked = new Set<string>();
  let failedPaths = 0;
  // Read by its own path, a link that cannot be resolved would count its files twice.
  const resolved = async (dir: string) => {
    const real = await NodeFS.realpath(dir).catch(() => null);
    if (real === null) failedPaths += 1;
    return real === null ? [] : [{ dir, real }];
  };
  for (let level = await resolved(root); level.length > 0;) {
    const fresh = level.filter(({ real }) => !walked.has(real) && walked.add(real));
    const read = await mapLimit(fresh, WALK_CONCURRENCY, async ({ dir, real }) => {
      try {
        return { dir, real, entries: await NodeFS.readdir(dir, { withFileTypes: true }) };
      } catch {
        failedPaths += 1;
        return null;
      }
    });
    const dirs: typeof level = [];
    const links: typeof level = [];
    for (const { dir, real, entries } of read.filter((listed) => listed !== null)) {
      for (const entry of entries) {
        const path = NodePath.join(dir, entry.name);
        const name = entry.name.replace(/\.zst$/, "");
        if (entry.isDirectory()) dirs.push({ dir: path, real: NodePath.join(real, entry.name) });
        else if (entry.isSymbolicLink() && (await isDirectory(path))) {
          links.push(...(await resolved(path)));
        } else if (fileName === undefined ? name.endsWith(".jsonl") : name === fileName) {
          paths.push(path);
        }
      }
    }
    level = [...dirs, ...links];
  }
  return { paths, failedPaths };
}

/** The regular files among `paths`, in order; one that vanished meanwhile is skipped. */
export async function statTranscripts(paths: readonly string[], concurrency = STAT_CONCURRENCY) {
  let failedPaths = 0;
  const files = await mapLimit(paths, concurrency, async (path) => {
    try {
      const stats = await statFile(path);
      return stats.isFile() ? { path, size: stats.size, mtimeMs: stats.mtimeMs } : null;
    } catch (error) {
      if (errorCode(error) !== "ENOENT") failedPaths += 1;
      return null;
    }
  });
  return { files: files.filter((file) => file !== null), failedPaths };
}

/**
 * Lists transcripts below `root` modified at or after `sinceMs`. The first copy of a duplicate
 * decides its session, so the order must match on machines holding the same files: readdir order
 * differs between file systems.
 */
export async function listTranscriptFiles(
  root: string,
  sinceMs: number,
  fileName?: string,
): Promise<TranscriptListing> {
  const found = await walkTranscripts(root, fileName);
  const walked = found.paths
    .map((path) => ({ path, key: NodePath.relative(root, path).replaceAll(NodePath.sep, "/") }))
    .sort((left, right) => (left.key < right.key ? -1 : left.key > right.key ? 1 : 0))
    .map(({ path }) => path);
  const { files, failedPaths } = await statTranscripts(walked);
  return {
    files: files.filter((file) => file.mtimeMs >= sinceMs),
    walked,
    failedPaths: found.failedPaths + failedPaths,
  };
}

/** FNV-1a of the `length` bytes before `offset`; null when the file is shorter. */
async function hashBefore(handle: NodeFS.FileHandle, offset: number, length: number) {
  const bytes = Buffer.alloc(length);
  const { bytesRead } = await handle.read(bytes, 0, length, offset - length);
  if (bytesRead !== length) return null;
  let hash = 0x811c9dc5;
  for (const byte of bytes) hash = Math.imul(hash ^ byte, 0x01000193);
  return hash >>> 0;
}

/** Plain files reuse one buffer, so a chunk is only valid until the next one is requested. */
async function* readChunks(
  handle: NodeFS.FileHandle,
  start: number,
  compressed: boolean,
): AsyncGenerator<Buffer> {
  if (compressed) {
    // Decoded byte offsets cannot resume the compressed input, so these always parse whole.
    yield* handle
      .createReadStream({ start, autoClose: false, highWaterMark: READ_CHUNK_BYTES })
      .pipe(NodeZlib.createZstdDecompress());
    return;
  }
  const buffer = Buffer.allocUnsafe(READ_CHUNK_BYTES);
  for (let position = start; ;) {
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, position);
    if (bytesRead === 0) return;
    position += bytesRead;
    yield buffer.subarray(0, bytesRead);
  }
}

export function readLine<State, Row>(
  format: TranscriptFormat<State, Row>,
  line: string,
  state: State,
  filePath = "",
): LineRecords<Row> {
  const entry = parseObject(line);
  return entry === null ? {} : format.parse(entry, state, filePath);
}

/** Returns null on read failure; caching it as empty would hide usage until size/mtime changes. */
export async function readTranscriptRecords<State, Row = UsageRecord>(
  filePath: string,
  format: TranscriptFormat<State, Row>,
  resumeFrom?: TranscriptParsePosition,
): Promise<(TranscriptParse<Row> & { readonly resumed: boolean }) | null> {
  const compressed = filePath.endsWith(".jsonl.zst");
  const marker = new RegExp(format.marker, "g");
  let handle: NodeFS.FileHandle | undefined;
  try {
    handle = await NodeFS.open(filePath, "r");
    let state = format.initial();
    let start = 0;
    if (!compressed && resumeFrom !== undefined && format.isState(resumeFrom.state)) {
      const { resumeOffset, guardLength, guardHash } = resumeFrom;
      const guard = await hashBefore(handle, resumeOffset, guardLength).catch(() => null);
      if (guardLength > 0 && guard === guardHash) {
        state = structuredClone(resumeFrom.state);
        start = resumeOffset;
      }
    }
    const readInto = (lines: Buffer, records: Row[], activities: ActivityRecord[]) => {
      // One character per byte: string positions are byte offsets, and no UTF-8 sequence holds an ASCII marker.
      const text = lines.toString("latin1");
      marker.lastIndex = 0;
      while (marker.test(text)) {
        const lineStart = text.lastIndexOf("\n", marker.lastIndex - 1) + 1;
        const newline = text.indexOf("\n", marker.lastIndex);
        const lineEnd = newline === -1 ? text.length : newline;
        const read = readLine(format, lines.toString("utf8", lineStart, lineEnd), state, filePath);
        for (const record of read.records ?? []) records.push(record);
        for (const activity of read.activities ?? []) activities.push(activity);
        marker.lastIndex = lineEnd;
      }
    };

    const records: Row[] = [];
    const activities: ActivityRecord[] = [];
    let resumeOffset = start;
    let scanOffset = start;
    let pending: Buffer[] = [];
    for await (const chunk of readChunks(handle, start, compressed)) {
      const firstEnd = chunk.indexOf(NEWLINE) + 1;
      const lastEnd = chunk.lastIndexOf(NEWLINE) + 1;
      if (lastEnd > 0) {
        readInto(Buffer.concat([...pending, chunk.subarray(0, firstEnd)]), records, activities);
        readInto(chunk.subarray(firstEnd, lastEnd), records, activities);
        pending = [];
        resumeOffset = scanOffset + lastEnd;
      }
      // Copy: the next read overwrites the chunk this segment points into.
      if (lastEnd < chunk.length) pending.push(Buffer.from(chunk.subarray(lastEnd)));
      scanOffset += chunk.length;
    }

    // The unfinished tail must not reach the saved state: the next scan reads it again.
    const committedState = structuredClone(state);
    const tailRecords: Row[] = [];
    const tailActivities: ActivityRecord[] = [];
    if (pending.length > 0) readInto(Buffer.concat(pending), tailRecords, tailActivities);

    const guardLength = compressed ? 0 : Math.min(GUARD_LENGTH, resumeOffset);
    return {
      records,
      tailRecords,
      activities,
      tailActivities,
      malformedRecords: format.readMalformedRecords?.(state) ?? [],
      position: {
        resumeOffset: compressed ? 0 : resumeOffset,
        guardLength,
        guardHash:
          guardLength === 0 ? 0 : ((await hashBefore(handle, resumeOffset, guardLength)) ?? 0),
        state: committedState,
      },
      resumed: start > 0,
    };
  } catch {
    return null;
  } finally {
    await handle?.close().catch(() => undefined);
  }
}
