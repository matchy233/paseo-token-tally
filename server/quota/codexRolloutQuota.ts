import * as NodeFS from "node:fs/promises";
import * as NodePath from "node:path";

import type { QuotaSnapshotInput } from "../../shared/contracts/quota.js";
import { codexDirectories } from "../usage/codex.js";
import { asObject, parseTimestampMs } from "../usage/records.js";
import { parseCodexRateLimitsPayload } from "./normalize.js";

const SAMPLE_BUCKET_MS = 15 * 60 * 1000;
const RATE_LIMIT_MARKER = '"rate_limits"';
const MAX_CACHED_FILES = 512;

/** Dedicated account key for unattributed passive rollout history so it never collides with live CLI accounts. */
export const CODEX_PASSIVE_ACCOUNT_KEY = "codex-passive";

interface CachedFileRollout {
  readonly mtimeMs: number;
  readonly size: number;
  readonly accountKey: string;
  readonly snapshots: readonly QuotaSnapshotInput[];
}

const fileCache = new Map<string, CachedFileRollout>();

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

async function collectJsonlFiles(
  dir: string,
  sinceMs: number,
  out: ScannedFileEntry[],
): Promise<void> {
  let entries;
  try {
    entries = await NodeFS.readdir(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    const fullPath = NodePath.join(dir, entry.name);
    if (entry.isDirectory()) {
      await collectJsonlFiles(fullPath, sinceMs, out);
      continue;
    }
    if (!entry.isFile() || !entry.name.endsWith(".jsonl")) continue;
    try {
      const stat = await NodeFS.stat(fullPath);
      if (stat.mtimeMs >= sinceMs) {
        out.push({ path: fullPath, mtimeMs: stat.mtimeMs, size: stat.size });
      }
    } catch {
      // Ignore vanished files.
    }
  }
}

async function readFileSnapshots(
  entry: ScannedFileEntry,
  accountKey: string,
): Promise<readonly QuotaSnapshotInput[]> {
  const cached = fileCache.get(entry.path);
  if (
    cached &&
    cached.mtimeMs === entry.mtimeMs &&
    cached.size === entry.size &&
    cached.accountKey === accountKey
  ) {
    return cached.snapshots;
  }

  let text: string;
  try {
    text = await NodeFS.readFile(entry.path, "utf8");
  } catch {
    return [];
  }

  const perFile = new Map<string, QuotaSnapshotInput>();
  if (text.includes(RATE_LIMIT_MARKER)) {
    for (const line of text.split("\n")) {
      if (!line.includes(RATE_LIMIT_MARKER)) continue;
      for (const snap of parseCodexRolloutRateLimitLine(line, accountKey)) {
        const bucket = Math.floor(snap.capturedAtMs / SAMPLE_BUCKET_MS);
        const key = `${snap.accountKey}\0${snap.windowId}\0${bucket}`;
        const existing = perFile.get(key);
        if (!existing || snap.capturedAtMs >= existing.capturedAtMs) {
          perFile.set(key, snap);
        }
      }
    }
  }

  const snapshots = [...perFile.values()];
  if (fileCache.size >= MAX_CACHED_FILES) {
    const oldestKey = fileCache.keys().next().value;
    if (oldestKey !== undefined) fileCache.delete(oldestKey);
  }
  fileCache.set(entry.path, {
    mtimeMs: entry.mtimeMs,
    size: entry.size,
    accountKey,
    snapshots,
  });
  return snapshots;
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
  const accountKey = options.accountKey ?? CODEX_PASSIVE_ACCOUNT_KEY;
  const dirs = codexDirectories(options.environment, options.home);
  const files: ScannedFileEntry[] = [];
  for (const dir of dirs) {
    await collectJsonlFiles(dir, options.sinceMs, files);
  }
  const byBucket = new Map<string, QuotaSnapshotInput>();

  for (const entry of files) {
    const snapshots = await readFileSnapshots(entry, accountKey);
    for (const snap of snapshots) {
      if (snap.capturedAtMs < options.sinceMs) continue;
      const bucket = Math.floor(snap.capturedAtMs / SAMPLE_BUCKET_MS);
      const key = `${snap.accountKey}\0${snap.windowId}\0${bucket}`;
      const existing = byBucket.get(key);
      if (!existing || snap.capturedAtMs >= existing.capturedAtMs) {
        byBucket.set(key, snap);
      }
    }
  }
  return [...byBucket.values()].sort((a, b) => a.capturedAtMs - b.capturedAtMs);
}
