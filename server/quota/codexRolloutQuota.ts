import * as NodeFS from "node:fs/promises";
import * as NodePath from "node:path";

import type { QuotaSnapshotInput } from "../../shared/contracts/quota.js";
import { codexDirectories } from "../usage/codex.js";
import { asObject, parseTimestampMs } from "../usage/records.js";
import { parseCodexRateLimitsPayload } from "./normalize.js";

const SAMPLE_BUCKET_MS = 15 * 60 * 1000;
const RATE_LIMIT_MARKER = '"rate_limits"';
const MAX_CACHED_FILES = 2048;
const SCAN_CONCURRENCY = 8;

/** Dedicated account key for unattributed passive rollout history so it never collides with live CLI accounts. */
export const CODEX_PASSIVE_ACCOUNT_KEY = "codex-passive";

interface CachedFileRollout {
  readonly mtimeMs: number;
  readonly size: number;
  readonly accountKey: string;
  readonly snapshots: readonly QuotaSnapshotInput[];
}

export interface FileFingerprint {
  readonly mtimeMs: number;
  readonly size: number;
  /** Earliest `sinceMs` cutoff already covered by a committed scan of this `(mtimeMs, size)`. */
  readonly coveredSinceMs: number;
}

export interface CodexRolloutScanResult {
  readonly snapshots: readonly QuotaSnapshotInput[];
  /** Fingerprints of files successfully read & parsed during this scan (stage until persisted!). */
  readonly scannedFingerprints: ReadonlyMap<string, FileFingerprint>;
  /** All `.jsonl` file paths currently observed on disk across Codex directories. */
  readonly seenPaths: ReadonlySet<string>;
  /** True if any matched file failed to read so callers do not suppress retry via cooldown. */
  readonly hadReadErrors: boolean;
}

const fileCache = new Map<string, CachedFileRollout>();

function getCachedRollout(
  path: string,
  mtimeMs: number,
  size: number,
  accountKey: string,
): CachedFileRollout | null {
  const cached = fileCache.get(path);
  if (
    !cached ||
    cached.mtimeMs !== mtimeMs ||
    cached.size !== size ||
    cached.accountKey !== accountKey
  ) {
    return null;
  }
  // Refresh LRU recency.
  fileCache.delete(path);
  fileCache.set(path, cached);
  return cached;
}

function setCachedRollout(path: string, entry: CachedFileRollout): void {
  if (fileCache.has(path)) {
    fileCache.delete(path);
  } else if (fileCache.size >= MAX_CACHED_FILES) {
    const oldestKey = fileCache.keys().next().value;
    if (oldestKey !== undefined) fileCache.delete(oldestKey);
  }
  fileCache.set(path, entry);
}

/** Parses one Codex rollout JSONL line into 0..2 passive quota snapshots when `rate_limits` is present. */
export function parseCodexRolloutRateLimitLine(
  line: string,
  accountKey = CODEX_PASSIVE_ACCOUNT_KEY,
): QuotaSnapshotInput[] {
  if (!line.includes(RATE_LIMIT_MARKER)) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch {
    return [];
  }
  const record = asObject(parsed);
  if (record === null || record["type"] !== "event_msg") return [];
  const payload = asObject(record["payload"]);
  if (payload === null || payload["type"] !== "token_count") return [];
  const rateLimits = asObject(payload["rate_limits"]);
  if (rateLimits === null) return [];
  const capturedAtMs = parseTimestampMs(record["timestamp"]);
  if (capturedAtMs === null) return [];

  return parseCodexRateLimitsPayload(rateLimits, {
    accountKey,
    accountLabel: accountKey === CODEX_PASSIVE_ACCOUNT_KEY ? "Local history" : accountKey,
    capturedAtMs,
    source: "passive",
  });
}

interface ScannedFileEntry {
  readonly path: string;
  readonly mtimeMs: number;
  readonly size: number;
}

async function runBounded<T>(
  items: readonly T[],
  limit: number,
  worker: (item: T) => Promise<void>,
): Promise<void> {
  if (items.length === 0) return;
  let index = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (index < items.length) {
      const current = items[index]!;
      index += 1;
      await worker(current);
    }
  });
  await Promise.all(workers);
}

/**
 * Walks all Codex session directories with bounded concurrency and filters files strictly by
 * `stat.mtimeMs >= sinceMs` rather than pruning `YYYY/MM/DD` directory names. Resumed older
 * sessions append new `rate_limits` events into their original creation-date directory, updating
 * `mtimeMs` even when the folder name is weeks or months old.
 */
async function collectJsonlFiles(
  dir: string,
  sinceMs: number,
  out: ScannedFileEntry[],
  seenPaths: Set<string>,
): Promise<void> {
  let entries;
  try {
    entries = await NodeFS.readdir(dir, { withFileTypes: true });
  } catch {
    return;
  }
  const subdirs: string[] = [];
  const jsonlPaths: string[] = [];

  for (const entry of entries) {
    const fullPath = NodePath.join(dir, entry.name);
    if (entry.isDirectory()) {
      subdirs.push(fullPath);
      continue;
    }
    if (entry.isFile() && entry.name.endsWith(".jsonl")) {
      jsonlPaths.push(fullPath);
      seenPaths.add(fullPath);
    }
  }

  await runBounded(jsonlPaths, SCAN_CONCURRENCY, async (fullPath) => {
    try {
      const stat = await NodeFS.stat(fullPath);
      if (stat.mtimeMs >= sinceMs) {
        out.push({ path: fullPath, mtimeMs: stat.mtimeMs, size: stat.size });
      }
    } catch {
      // Ignore vanished files.
    }
  });

  await runBounded(subdirs, SCAN_CONCURRENCY, async (subdir) => {
    await collectJsonlFiles(subdir, sinceMs, out, seenPaths);
  });
}

/**
 * Extracts matching JSONL lines via `indexOf` without calling `text.split("\n")`, avoiding
 * allocating thousands of huge transcript/diff strings per rollout file.
 */
function parseRolloutTextSnapshots(
  text: string,
  accountKey: string,
): readonly QuotaSnapshotInput[] {
  let pos = text.indexOf(RATE_LIMIT_MARKER);
  if (pos === -1) return [];

  const perFile = new Map<string, QuotaSnapshotInput>();
  const len = text.length;
  while (pos !== -1) {
    const lineStart = text.lastIndexOf("\n", pos) + 1;
    let lineEnd = text.indexOf("\n", pos + RATE_LIMIT_MARKER.length);
    if (lineEnd === -1) lineEnd = len;
    const line =
      lineEnd > lineStart && text.charCodeAt(lineEnd - 1) === 13
        ? text.slice(lineStart, lineEnd - 1)
        : text.slice(lineStart, lineEnd);

    for (const snap of parseCodexRolloutRateLimitLine(line, accountKey)) {
      const bucket = Math.floor(snap.capturedAtMs / SAMPLE_BUCKET_MS);
      const key = `${snap.accountKey}\0${snap.windowId}\0${bucket}`;
      const existing = perFile.get(key);
      if (!existing || snap.capturedAtMs >= existing.capturedAtMs) {
        perFile.set(key, snap);
      }
    }
    pos = lineEnd >= len ? -1 : text.indexOf(RATE_LIMIT_MARKER, lineEnd + 1);
  }
  return [...perFile.values()];
}

type ReadFileResult =
  | { readonly ok: true; readonly snapshots: readonly QuotaSnapshotInput[] }
  | { readonly ok: false };

async function readFileSnapshots(
  entry: ScannedFileEntry,
  accountKey: string,
): Promise<ReadFileResult> {
  const cached = getCachedRollout(entry.path, entry.mtimeMs, entry.size, accountKey);
  if (cached) return { ok: true, snapshots: cached.snapshots };

  let text: string;
  try {
    text = await NodeFS.readFile(entry.path, "utf8");
  } catch {
    return { ok: false };
  }

  const snapshots = parseRolloutTextSnapshots(text, accountKey);
  setCachedRollout(entry.path, {
    mtimeMs: entry.mtimeMs,
    size: entry.size,
    accountKey,
    snapshots,
  });
  return { ok: true, snapshots };
}

/**
 * Passively scans local Codex rollout JSONL logs and returns staged file fingerprints without
 * mutating `knownFiles`. Callers must publish `scannedFingerprints` only after durable persistence
 * succeeds so failed writes or read errors are always retried.
 */
export async function scanCodexRolloutRateLimitsWithFingerprints(options: {
  readonly environment: NodeJS.ProcessEnv;
  readonly home: string;
  readonly sinceMs: number;
  readonly accountKey?: string;
  readonly knownFiles?: ReadonlyMap<string, FileFingerprint>;
}): Promise<CodexRolloutScanResult> {
  const accountKey = options.accountKey ?? CODEX_PASSIVE_ACCOUNT_KEY;
  const knownFiles = options.knownFiles;
  const dirs = codexDirectories(options.environment, options.home);
  const files: ScannedFileEntry[] = [];
  const seenPaths = new Set<string>();
  for (const dir of dirs) {
    await collectJsonlFiles(dir, options.sinceMs, files, seenPaths);
  }

  const targetFiles = knownFiles
    ? files.filter((entry) => {
        const known = knownFiles.get(entry.path);
        return (
          !known ||
          known.mtimeMs !== entry.mtimeMs ||
          known.size !== entry.size ||
          known.coveredSinceMs > options.sinceMs
        );
      })
    : files;

  const byBucket = new Map<string, QuotaSnapshotInput>();
  const scannedFingerprints = new Map<string, FileFingerprint>();
  let hadReadErrors = false;

  await runBounded(targetFiles, SCAN_CONCURRENCY, async (entry) => {
    const read = await readFileSnapshots(entry, accountKey);
    if (!read.ok) {
      hadReadErrors = true;
      return;
    }
    const prev = knownFiles?.get(entry.path);
    const coveredSinceMs =
      prev && prev.mtimeMs === entry.mtimeMs && prev.size === entry.size
        ? Math.min(prev.coveredSinceMs, options.sinceMs)
        : options.sinceMs;
    scannedFingerprints.set(entry.path, {
      mtimeMs: entry.mtimeMs,
      size: entry.size,
      coveredSinceMs,
    });
    for (const snap of read.snapshots) {
      if (snap.capturedAtMs < options.sinceMs) continue;
      const bucket = Math.floor(snap.capturedAtMs / SAMPLE_BUCKET_MS);
      const key = `${snap.accountKey}\0${snap.windowId}\0${bucket}`;
      const existing = byBucket.get(key);
      if (!existing || snap.capturedAtMs >= existing.capturedAtMs) {
        byBucket.set(key, snap);
      }
    }
  });

  return {
    snapshots: [...byBucket.values()].sort((a, b) => a.capturedAtMs - b.capturedAtMs),
    scannedFingerprints,
    seenPaths,
    hadReadErrors,
  };
}

/**
 * Passively scans local Codex rollout JSONL logs for `token_count` `rate_limits` events,
 * downsampling to at most one snapshot per 15 minutes per window and caching unchanged files
 * by `(mtimeMs, size)`.
 */
export async function scanCodexRolloutRateLimits(options: {
  readonly environment: NodeJS.ProcessEnv;
  readonly home: string;
  readonly sinceMs: number;
  readonly accountKey?: string;
}): Promise<QuotaSnapshotInput[]> {
  const result = await scanCodexRolloutRateLimitsWithFingerprints(options);
  return [...result.snapshots];
}
