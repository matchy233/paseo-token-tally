// Ported from T3 Code (MIT, Copyright (c) 2026 T3 Tools Inc.)
// Source: apps/server/src/usage/usageTranscriptReader.ts. T3 streams lines over 8 MB through a
// field-selecting JSON reader; this port parses every line whole, which gives the same records.
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";
import * as NodeZlib from "node:zlib";

import type { TranscriptFormat, UsageRecord } from "./records.js";

export interface TranscriptFile {
  readonly path: string;
  readonly size: number;
  readonly mtimeMs: number;
}

/** Resume only if bytes before resumeOffset match the guard hash; rewritten files would corrupt totals. */
export interface TranscriptParsePosition {
  readonly resumeOffset: number;
  readonly guardLength: number;
  readonly guardHash: number;
  /** The format's state after the last complete line, or null for stateless formats. */
  readonly state: unknown;
}

export interface TranscriptParseResult {
  readonly records: readonly UsageRecord[];
  /** Unterminated tail records stay outside records/position so the next scan rereads them. */
  readonly tailRecords: readonly UsageRecord[];
  readonly malformedRecords: readonly number[];
  readonly position: TranscriptParsePosition;
  readonly resumed: boolean;
}

export const GUARD_LENGTH = 64;
const READ_CHUNK_BYTES = 256 * 1024;
const NEWLINE = 0x0a;
const CARRIAGE_RETURN = 0x0d;
const STAT_CONCURRENCY = 32;
const WALK_CONCURRENCY = 16;
// Measured about 3x faster than the promise API's stat across 20,000 transcripts.
const statFile = NodeUtil.promisify(NodeFS.stat);

function fnv1a(buffer: Buffer): number {
  let hash = 0x811c9dc5;
  for (let index = 0; index < buffer.length; index += 1) {
    hash ^= buffer[index]!;
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

const isTranscriptName = (name: string, fileName: string | undefined) =>
  fileName === undefined
    ? name.endsWith(".jsonl") || name.endsWith(".jsonl.zst")
    : name === fileName || name === `${fileName}.zst`;

/**
 * Lists transcripts below `root` modified at or after `sinceMs`. Keeps readdir order, since the
 * first copy of a duplicate decides its bucket. `walked` is every transcript path, whatever its mtime.
 */
export async function listTranscriptFiles(
  root: string,
  sinceMs: number,
  fileName?: string,
): Promise<{
  readonly files: readonly TranscriptFile[];
  readonly walked: readonly string[];
  readonly failedPaths: number;
}> {
  let failedPaths = 0;
  let reading = 0;
  const waiting: Array<() => void> = [];
  const walk = async (dir: string): Promise<readonly string[]> => {
    if (reading < WALK_CONCURRENCY) reading += 1;
    else await new Promise<void>((resume) => waiting.push(resume));
    let entries;
    try {
      entries = await NodeFSP.readdir(dir, { withFileTypes: true });
    } catch {
      failedPaths += 1;
      return [];
    } finally {
      // A waiting directory takes over this slot, so the count only drops when none waits.
      const next = waiting.shift();
      if (next === undefined) reading -= 1;
      else next();
    }
    const found = await Promise.all(
      entries.map((entry) => {
        const child = NodePath.join(dir, entry.name);
        if (entry.isDirectory()) return walk(child);
        return isTranscriptName(entry.name, fileName) ? [child] : [];
      }),
    );
    return found.flat();
  };
  const candidates = await walk(root);

  const found: Array<TranscriptFile | undefined> = Array.from({ length: candidates.length });
  const queue = candidates.entries();
  const statQueued = async (): Promise<void> => {
    for (const [index, path] of queue) {
      try {
        const stats = await statFile(path);
        if (stats.mtimeMs >= sinceMs)
          found[index] = { path, size: stats.size, mtimeMs: stats.mtimeMs };
      } catch (error) {
        if (!(error instanceof Error && "code" in error && error.code === "ENOENT"))
          failedPaths += 1;
      }
    }
  };
  await Promise.all(
    Array.from({ length: Math.min(STAT_CONCURRENCY, candidates.length) }, statQueued),
  );
  return { files: found.filter((file) => file !== undefined), walked: candidates, failedPaths };
}

async function guardMatches(
  handle: NodeFSP.FileHandle,
  position: TranscriptParsePosition,
): Promise<boolean> {
  if (position.guardLength <= 0 || position.guardLength > GUARD_LENGTH) return false;
  if (position.guardLength > position.resumeOffset) return false;
  try {
    const window = Buffer.alloc(position.guardLength);
    const { bytesRead } = await handle.read(
      window,
      0,
      position.guardLength,
      position.resumeOffset - position.guardLength,
    );
    return bytesRead === position.guardLength && fnv1a(window) === position.guardHash;
  } catch {
    return false;
  }
}

/** Plain files reuse one buffer, so a chunk is only valid until the next one is requested. */
async function* readChunks(
  handle: NodeFSP.FileHandle,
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
  for (let position = start; ; ) {
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, position);
    if (bytesRead === 0) return;
    position += bytesRead;
    yield buffer.subarray(0, bytesRead);
  }
}

// Match ASCII markers as raw bytes: UTF-8 cannot false-match them mid-sequence, and no line string is allocated.
function transcriptLineGate(markers: readonly string[]) {
  const needles = markers.map((marker) => Buffer.from(marker));
  return (line: Buffer) => needles.some((needle) => line.includes(needle));
}

function resumableState<State>(
  format: TranscriptFormat<State>,
  compressed: boolean,
  resumeFrom: TranscriptParsePosition | undefined,
): { readonly state: State } | null {
  if (compressed || resumeFrom === undefined || resumeFrom.resumeOffset <= 0) return null;
  if (format.state === undefined) return { state: undefined as State };
  return format.state.isValid(resumeFrom.state)
    ? { state: structuredClone(resumeFrom.state) }
    : null;
}

/** Returns null on read failure; caching it as empty would hide usage until size/mtime changes. */
export async function readTranscriptRecords<State>(
  filePath: string,
  format: TranscriptFormat<State>,
  resumeFrom?: TranscriptParsePosition,
): Promise<TranscriptParseResult | null> {
  const compressed = filePath.endsWith(".jsonl.zst");
  let handle: NodeFSP.FileHandle;
  try {
    handle = await NodeFSP.open(filePath, "r");
  } catch {
    return null;
  }
  try {
    let state = format.state === undefined ? (undefined as State) : format.state.initial();
    let start = 0;
    let resumed = false;
    const saved = resumableState(format, compressed, resumeFrom);
    if (saved !== null && resumeFrom !== undefined && (await guardMatches(handle, resumeFrom))) {
      state = saved.state;
      start = resumeFrom.resumeOffset;
      resumed = true;
    }

    const mightCarryUsage = transcriptLineGate(format.usageMarkers);
    const parseLine = (line: Buffer, lineState: State, out: UsageRecord[]) => {
      if (!mightCarryUsage(line)) return;
      const content = line.at(-1) === CARRIAGE_RETURN ? line.subarray(0, -1) : line;
      for (const record of format.parseLine(content.toString("utf8"), lineState)) out.push(record);
    };

    const records: UsageRecord[] = [];
    let resumeOffset = start;
    let scanOffset = start;
    let pending: Buffer[] = [];
    for await (const chunk of readChunks(handle, start, compressed)) {
      let lineStart = 0;
      while (lineStart < chunk.length) {
        const newlineIndex = chunk.indexOf(NEWLINE, lineStart);
        if (newlineIndex === -1) {
          // Copy: the next read overwrites the chunk this segment points into.
          pending.push(Buffer.from(chunk.subarray(lineStart)));
          break;
        }
        const segment = chunk.subarray(lineStart, newlineIndex);
        parseLine(
          pending.length === 0 ? segment : Buffer.concat([...pending, segment]),
          state,
          records,
        );
        pending = [];
        lineStart = newlineIndex + 1;
        resumeOffset = scanOffset + lineStart;
      }
      scanOffset += chunk.length;
    }

    // Parse the unfinished tail against a copy so the next scan can replay from resumeOffset.
    const committedState = format.state === undefined ? null : structuredClone(state);
    const tailState = format.state === undefined ? state : structuredClone(state);
    const tailRecords: UsageRecord[] = [];
    if (pending.length > 0) parseLine(Buffer.concat(pending), tailState, tailRecords);

    const guardLength = compressed ? 0 : Math.min(GUARD_LENGTH, resumeOffset);
    let guardHash = 0;
    if (guardLength > 0) {
      const window = Buffer.alloc(guardLength);
      await handle.read(window, 0, guardLength, resumeOffset - guardLength);
      guardHash = fnv1a(window);
    }
    return {
      records,
      tailRecords,
      malformedRecords: format.readMalformedRecords?.(tailState) ?? [],
      position: {
        resumeOffset: compressed ? 0 : resumeOffset,
        guardLength,
        guardHash,
        state: committedState,
      },
      resumed,
    };
  } catch {
    return null;
  } finally {
    await handle.close().catch(() => undefined);
  }
}
