import { createHash } from "node:crypto";
import * as NodeFS from "node:fs/promises";
import * as NodePath from "node:path";

import type { QuotaSnapshotInput } from "../../shared/contracts/quota.js";
import { discoverCodexHomes } from "../codexHomes.js";
import { isMissing, mapLimit, realPath } from "../files.js";
import type { AccountHome, ProviderConfigClient } from "../instanceHomes.js";
import { asObject } from "../json.js";
import { codexSessionDirectories } from "../usage/codex.js";
import { parseTimestampMs, STATELESS, type TranscriptFormat } from "../usage/records.js";
import {
  readLine,
  readTranscriptRecords,
  statTranscripts,
  type TranscriptFile,
  type TranscriptParsePosition,
} from "../usage/transcripts.js";
import { CODEX_PASSIVE_ACCOUNT_KEY, parseCodexRateLimitsPayload } from "./normalize.js";

const SAMPLE_BUCKET_MS = 15 * 60 * 1000;
const MAX_SAVED_ROLLOUTS = 2048;
const SCAN_CONCURRENCY = 8;

interface ScanOptions {
  readonly environment: NodeJS.ProcessEnv;
  readonly home: string;
  readonly sinceMs: number;
  readonly accountKey?: string;
  readonly paseo?: ProviderConfigClient | undefined;
}

export interface FileFingerprint extends Omit<TranscriptFile, "path"> {
  /** The earliest `sinceMs` a stored scan of this size and mtime had. */
  readonly coveredSinceMs: number;
}

export interface CodexRolloutScanResult {
  /** Null when not every home could be found. */
  readonly homeCount: number | null;
  readonly snapshots: readonly QuotaSnapshotInput[];
  /** The files read by this scan. They count as known once their snapshots are stored. */
  readonly scannedFingerprints: ReadonlyMap<string, FileFingerprint>;
  /** Every rollout on disk, whatever its mtime. */
  readonly seenPaths: ReadonlySet<string>;
  readonly hadReadErrors: boolean;
}

const rateLimitFormat = (accountKey: string): TranscriptFormat<null, QuotaSnapshotInput> => ({
  ...STATELESS,
  provider: "codex",
  marker: /"rate_limits"/,
  parse(entry) {
    const payload = entry["type"] === "event_msg" ? asObject(entry["payload"]) : null;
    const capturedAtMs = parseTimestampMs(entry["timestamp"]);
    if (payload?.["type"] !== "token_count" || capturedAtMs === null) return {};
    return {
      records: parseCodexRateLimitsPayload(payload["rate_limits"], {
        accountKey,
        accountLabel: accountKey === CODEX_PASSIVE_ACCOUNT_KEY ? null : accountKey,
        capturedAtMs,
        source: "passive",
      }),
    };
  },
});

/** The limits a rollout line reports, one per window. */
export function parseCodexRolloutRateLimitLine(
  line: string,
  accountKey = CODEX_PASSIVE_ACCOUNT_KEY,
): QuotaSnapshotInput[] {
  const format = rateLimitFormat(accountKey);
  return format.marker.test(line) ? [...(readLine(format, line, null).records ?? [])] : [];
}

/** Keeps each window's last snapshot of every 15 minutes. */
function newestPerBucket(snapshots: readonly QuotaSnapshotInput[]): QuotaSnapshotInput[] {
  const newest = new Map<string, QuotaSnapshotInput>();
  for (const snapshot of snapshots) {
    const { accountKey, windowId, capturedAtMs } = snapshot;
    const key = `${accountKey}\0${windowId}\0${Math.floor(capturedAtMs / SAMPLE_BUCKET_MS)}`;
    if (capturedAtMs >= (newest.get(key)?.capturedAtMs ?? -Infinity)) newest.set(key, snapshot);
  }
  return [...newest.values()];
}

/** Marks `key` as the latest used entry and drops the one unused for longest beyond `limit`. */
export function keepRecent<T>(map: Map<string, T>, key: string, value: T, limit: number): void {
  map.delete(key);
  map.set(key, value);
  if (map.size > limit) map.delete(map.keys().next().value!);
}

interface SavedRollout extends Omit<TranscriptFile, "path"> {
  readonly accountKey: string;
  readonly position: TranscriptParsePosition;
  readonly samples: readonly QuotaSnapshotInput[];
  /** From the unfinished last line, which the next read parses again. */
  readonly tailSamples: readonly QuotaSnapshotInput[];
}

const savedRollouts = new Map<string, SavedRollout>();

/** A file's downsampled snapshots, or null when it cannot be read. */
async function readRollout({ path, size, mtimeMs }: TranscriptFile, accountKey: string) {
  let saved = savedRollouts.get(path);
  if (saved?.accountKey !== accountKey) saved = undefined;
  if (saved?.size !== size || saved.mtimeMs !== mtimeMs) {
    const resumeFrom = saved && saved.size < size ? saved.position : undefined;
    const read = await readTranscriptRecords(path, rateLimitFormat(accountKey), resumeFrom);
    if (read === null) return null;
    saved = {
      size,
      mtimeMs,
      accountKey,
      position: read.position,
      samples: newestPerBucket([...(read.resumed && saved ? saved.samples : []), ...read.records]),
      tailSamples: read.tailRecords,
    };
  }
  keepRecent(savedRollouts, path, saved, MAX_SAVED_ROLLOUTS);
  return [...saved.samples, ...saved.tailSamples];
}

/** Every rollout below `root`. No link is followed: it may lead into another home. */
async function findRollouts(root: string) {
  const paths: string[] = [];
  let hadErrors = false;
  for (let level = [root]; level.length > 0;) {
    const listings = await mapLimit(level, SCAN_CONCURRENCY, async (dir) => {
      try {
        return await NodeFS.readdir(dir, { withFileTypes: true });
      } catch (error) {
        hadErrors ||= !isMissing(error);
        return [];
      }
    });
    level = [];
    for (const entry of listings.flat()) {
      const path = NodePath.join(entry.parentPath, entry.name);
      if (entry.isDirectory()) level.push(path);
      else if (entry.isFile() && entry.name.endsWith(".jsonl")) paths.push(path);
    }
  }
  return { paths, hadErrors };
}

interface RolloutDirectory {
  readonly dir: string;
  readonly accountKey: string;
  readonly accountLabel: string | null;
}

/**
 * The session directories of every Codex home. The default home keeps the plain key so its stored
 * history continues; every other home gets its own, so equal time buckets do not overwrite each
 * other. A directory several homes link to is read once, as the first home's.
 */
async function rolloutDirectories(homes: readonly AccountHome[], accountKey: string) {
  const found = new Map<string, RolloutDirectory>();
  for (const [index, { dir: homeDir, label }] of homes.entries()) {
    const hash = createHash("sha256")
      .update(await realPath(homeDir))
      .digest("hex");
    const owner =
      index === 0
        ? { accountKey, accountLabel: null }
        : {
            accountKey: `${accountKey}:${hash.slice(0, 12)}`,
            accountLabel: `Local history · ${label}`,
          };
    for (const dir of codexSessionDirectories(homeDir)) {
      const real = await realPath(dir);
      if (!found.has(real)) found.set(real, { dir, ...owner });
    }
  }
  return [...found.values()];
}

/** Reads the limits in every rollout modified since `sinceMs` that `knownFiles` does not cover. */
export async function scanCodexRolloutRateLimitsWithFingerprints(
  options: ScanOptions & { readonly knownFiles?: ReadonlyMap<string, FileFingerprint> },
): Promise<CodexRolloutScanResult> {
  const { sinceMs, knownFiles, accountKey: defaultKey = CODEX_PASSIVE_ACCOUNT_KEY } = options;
  const { homes, complete } = await discoverCodexHomes(options);
  const seenPaths = new Set<string>();
  const changed: (RolloutDirectory & { readonly file: TranscriptFile })[] = [];
  let hadReadErrors = false;
  for (const directory of await rolloutDirectories(homes, defaultKey)) {
    const { paths, hadErrors } = await findRollouts(directory.dir);
    const { files, failedPaths } = await statTranscripts(paths, SCAN_CONCURRENCY);
    hadReadErrors ||= hadErrors || failedPaths > 0;
    for (const path of paths) seenPaths.add(path);
    for (const file of files) {
      const known = knownFiles?.get(file.path);
      const isCovered =
        known?.size === file.size &&
        known.mtimeMs === file.mtimeMs &&
        known.coveredSinceMs <= sinceMs;
      if (file.mtimeMs >= sinceMs && !isCovered) changed.push({ ...directory, file });
    }
  }

  const scannedFingerprints = new Map<string, FileFingerprint>();
  const snapshots: QuotaSnapshotInput[] = [];
  await mapLimit(changed, SCAN_CONCURRENCY, async ({ file, accountKey, accountLabel }) => {
    const samples = await readRollout(file, accountKey);
    if (samples === null) {
      hadReadErrors = true;
      return;
    }
    const { path, size, mtimeMs } = file;
    scannedFingerprints.set(path, { size, mtimeMs, coveredSinceMs: sinceMs });
    for (const sample of samples) {
      if (sample.capturedAtMs < sinceMs) continue;
      snapshots.push(accountLabel === null ? sample : { ...sample, accountLabel });
    }
  });
  return {
    homeCount: complete || !options.paseo ? homes.length : null,
    snapshots: newestPerBucket(snapshots).sort(
      (left, right) => left.capturedAtMs - right.capturedAtMs,
    ),
    scannedFingerprints,
    seenPaths,
    hadReadErrors,
  };
}

export async function scanCodexRolloutRateLimits(
  options: ScanOptions,
): Promise<QuotaSnapshotInput[]> {
  return [...(await scanCodexRolloutRateLimitsWithFingerprints(options)).snapshots];
}
