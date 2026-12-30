import { createHash } from "node:crypto";
import * as NodeFS from "node:fs/promises";
import * as NodePath from "node:path";
import { StringDecoder } from "node:string_decoder";

import type { QuotaSnapshotInput } from "../../shared/contracts/quota.js";
import { discoverCodexHomes } from "../codexHomes.js";
import type { AccountHome, ProviderConfigClient } from "../instanceHomes.js";
import { codexSessionDirectories } from "../usage/codex.js";
import { asObject } from "../json.js";
import { parseTimestampMs } from "../usage/records.js";
import { parseCodexRateLimitsPayload } from "./normalize.js";

const SAMPLE_BUCKET_MS = 15 * 60 * 1000;
const RATE_LIMIT_MARKER = '"rate_limits"';
const MAX_CACHED_FILES = 2048;
const SCAN_CONCURRENCY = 8;
const STREAM_CHUNK_BYTES = 256 * 1024;

/** Dedicated account key for unattributed passive rollout history so it never collides with live CLI accounts. */
export const CODEX_PASSIVE_ACCOUNT_KEY = "codex-passive";

interface CachedFileRollout {
  readonly mtimeMs: number;
  readonly size: number;
  readonly accountKey: string;
  readonly snapshots: readonly QuotaSnapshotInput[];
  readonly byBucket: ReadonlyMap<string, QuotaSnapshotInput>;
}

export interface FileFingerprint {
  readonly mtimeMs: number;
  readonly size: number;
  /** Earliest `sinceMs` cutoff already covered by a committed scan of this `(mtimeMs, size)`. */
  readonly coveredSinceMs: number;
}

export interface CodexRolloutScanResult {
  readonly homeCount: number | null;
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

function getGrownRolloutCache(
  path: string,
  size: number,
  accountKey: string,
): CachedFileRollout | null {
  const cached = fileCache.get(path);
  if (!cached || cached.accountKey !== accountKey || size <= cached.size) return null;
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

function createConcurrencyLimiter(limit: number) {
  let active = 0;
  const waiting: Array<() => void> = [];
  return async function run<T>(task: () => Promise<T>): Promise<T> {
    if (active >= limit) {
      await new Promise<void>((resolve) => waiting.push(resolve));
    }
    active += 1;
    try {
      return await task();
    } finally {
      active -= 1;
      waiting.shift()?.();
    }
  };
}

function isIgnorableDiscoveryError(error: unknown, ignoreNotDir: boolean): boolean {
  const code = (error as NodeJS.ErrnoException | null)?.code;
  return code === "ENOENT" || (ignoreNotDir && code === "ENOTDIR");
}

/**
 * Walks all Codex session directories under one scan-wide concurrency budget and filters files
 * strictly by `stat.mtimeMs >= sinceMs` rather than pruning `YYYY/MM/DD` directory names.
 */
async function collectJsonlFiles(
  rootDir: string,
  sinceMs: number,
  out: ScannedFileEntry[],
  seenPaths: Set<string>,
  limit: <T>(task: () => Promise<T>) => Promise<T>,
): Promise<boolean> {
  let hadDiscoveryErrors = false;
  const jsonlPaths: string[] = [];

  async function walk(dir: string): Promise<void> {
    let entries;
    try {
      entries = await limit(() => NodeFS.readdir(dir, { withFileTypes: true }));
    } catch (error) {
      if (!isIgnorableDiscoveryError(error, true)) hadDiscoveryErrors = true;
      return;
    }
    const subdirs: string[] = [];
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
    if (subdirs.length > 0) {
      await Promise.all(subdirs.map((subdir) => walk(subdir)));
    }
  }

  await walk(rootDir);

  await Promise.all(
    jsonlPaths.map((fullPath) =>
      limit(async () => {
        try {
          const stat = await NodeFS.stat(fullPath);
          if (stat.mtimeMs >= sinceMs) {
            out.push({ path: fullPath, mtimeMs: stat.mtimeMs, size: stat.size });
          }
        } catch (error) {
          if (!isIgnorableDiscoveryError(error, false)) hadDiscoveryErrors = true;
        }
      }),
    ),
  );

  return hadDiscoveryErrors;
}

function mergeRateLimitLine(
  line: string,
  accountKey: string,
  perFile: Map<string, QuotaSnapshotInput>,
): void {
  if (!line.includes(RATE_LIMIT_MARKER)) return;
  for (const snap of parseCodexRolloutRateLimitLine(line, accountKey)) {
    const bucket = Math.floor(snap.capturedAtMs / SAMPLE_BUCKET_MS);
    const key = `${snap.accountKey}\0${snap.windowId}\0${bucket}`;
    const existing = perFile.get(key);
    if (!existing || snap.capturedAtMs >= existing.capturedAtMs) {
      perFile.set(key, snap);
    }
  }
}

/** Streams a JSONL file from `startOffset` in fixed chunks to avoid loading multi-MB rollouts at once. */
async function scanRolloutFileFromOffset(
  filePath: string,
  startOffset: number,
  accountKey: string,
  perFile: Map<string, QuotaSnapshotInput>,
): Promise<boolean> {
  let handle: NodeFS.FileHandle | null = null;
  try {
    handle = await NodeFS.open(filePath, "r");
    const buffer = Buffer.allocUnsafe(STREAM_CHUNK_BYTES);
    const decoder = new StringDecoder("utf8");
    let offset = startOffset;
    let carry = "";
    for (;;) {
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, offset);
      if (bytesRead === 0) break;
      offset += bytesRead;
      const chunk = carry + decoder.write(buffer.subarray(0, bytesRead));
      let lineStart = 0;
      for (;;) {
        const nl = chunk.indexOf("\n", lineStart);
        if (nl === -1) break;
        const lineEnd = nl > lineStart && chunk.charCodeAt(nl - 1) === 13 ? nl - 1 : nl;
        mergeRateLimitLine(chunk.slice(lineStart, lineEnd), accountKey, perFile);
        lineStart = nl + 1;
      }
      carry = chunk.slice(lineStart);
    }
    const tail = carry + decoder.end();
    if (tail.length > 0) {
      const clean = tail.endsWith("\r") ? tail.slice(0, -1) : tail;
      mergeRateLimitLine(clean, accountKey, perFile);
    }
    return true;
  } catch {
    return false;
  } finally {
    if (handle !== null) {
      await handle.close().catch(() => {});
    }
  }
}

type ReadFileResult =
  { readonly ok: true; readonly snapshots: readonly QuotaSnapshotInput[] } | { readonly ok: false };

async function readFileSnapshots(
  entry: ScannedFileEntry,
  accountKey: string,
): Promise<ReadFileResult> {
  const cached = getCachedRollout(entry.path, entry.mtimeMs, entry.size, accountKey);
  if (cached) return { ok: true, snapshots: cached.snapshots };

  const grown = getGrownRolloutCache(entry.path, entry.size, accountKey);
  const perFile = grown ? new Map(grown.byBucket) : new Map<string, QuotaSnapshotInput>();
  const startOffset = grown ? grown.size : 0;

  const ok = await scanRolloutFileFromOffset(entry.path, startOffset, accountKey, perFile);
  if (!ok) return { ok: false };

  const snapshots = [...perFile.values()];
  setCachedRollout(entry.path, {
    mtimeMs: entry.mtimeMs,
    size: entry.size,
    accountKey,
    snapshots,
    byBucket: perFile,
  });
  return { ok: true, snapshots };
}

interface RolloutDirectory {
  readonly dir: string;
  readonly accountKey: string;
  readonly accountLabel: string | null;
}

/**
 * Session directories of every Codex home. The default home keeps the unsuffixed key so its stored
 * history continues; every other home gets its own, so equal time buckets do not overwrite each
 * other. A directory several homes link to is read once, as the first home's.
 */
async function rolloutDirectories(
  homes: readonly AccountHome[],
  accountKey: string,
): Promise<RolloutDirectory[]> {
  const found = new Map<string, RolloutDirectory>();
  for (const [index, home] of homes.entries()) {
    const target = await NodeFS.realpath(home.dir).catch(() => home.dir);
    const identity =
      index === 0
        ? { accountKey, accountLabel: null }
        : {
            accountKey: `${accountKey}:${createHash("sha256").update(target).digest("hex").slice(0, 12)}`,
            accountLabel: `Local history · ${home.label}`,
          };
    for (const dir of codexSessionDirectories(home.dir)) {
      const real = await NodeFS.realpath(dir).catch(() => dir);
      if (!found.has(real)) found.set(real, { dir, ...identity });
    }
  }
  return [...found.values()];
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
  readonly paseo?: ProviderConfigClient | undefined;
}): Promise<CodexRolloutScanResult> {
  const knownFiles = options.knownFiles;
  const { homes, complete } = await discoverCodexHomes(options);
  const directories = await rolloutDirectories(
    homes,
    options.accountKey ?? CODEX_PASSIVE_ACCOUNT_KEY,
  );
  const files: (ScannedFileEntry & Omit<RolloutDirectory, "dir">)[] = [];
  const seenPaths = new Set<string>();
  const fsLimit = createConcurrencyLimiter(SCAN_CONCURRENCY);
  let hadReadErrors = false;
  for (const { dir, accountKey, accountLabel } of directories) {
    const inDirectory: ScannedFileEntry[] = [];
    if (await collectJsonlFiles(dir, options.sinceMs, inDirectory, seenPaths, fsLimit)) {
      hadReadErrors = true;
    }
    for (const entry of inDirectory) files.push({ ...entry, accountKey, accountLabel });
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

  await runBounded(targetFiles, SCAN_CONCURRENCY, async (entry) => {
    const read = await readFileSnapshots(entry, entry.accountKey);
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
        const { accountLabel } = entry;
        byBucket.set(key, accountLabel === null ? snap : { ...snap, accountLabel });
      }
    }
  });

  return {
    homeCount: complete || !options.paseo ? homes.length : null,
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
  readonly paseo?: ProviderConfigClient | undefined;
}): Promise<QuotaSnapshotInput[]> {
  const result = await scanCodexRolloutRateLimitsWithFingerprints(options);
  return [...result.snapshots];
}
