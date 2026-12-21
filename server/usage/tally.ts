// Ported from T3 Code (MIT, Copyright (c) 2026 T3 Tools Inc.)
// Source: the aggregation loop and source reporting in apps/server/src/usage/UsageService.ts.
import { createHash } from "node:crypto";

import type { ProviderSource, UsageProvider } from "../../shared/contracts/usage.js";
import type { ActivityAggregator } from "./activity.js";
import type { UsageAggregator } from "./aggregate.js";
import type { UsageRecord } from "./records.js";
import type { ScannedDir, ScannedFile } from "./transcriptScan.js";

const STORE_SAMPLE_SIZE = 32;

/** Providers whose sessions can appear in more than one file (moved Codex rollouts). */
export type SharedSessionProviders = ReadonlySet<UsageProvider>;

export interface ProviderTally {
  readonly sessions: Set<string>;
  scannedFiles: number;
  malformed: number;
}

/**
 * Keeps records inside [sinceMs, untilMs). A keyed copy outside the window stays, so it still
 * claims its key and a later copy is not counted.
 */
export function windowDirs(
  scanned: readonly ScannedDir[],
  sinceMs: number,
  untilMs: number,
): ScannedDir[] {
  const inWindow = (timestampMs: number) => timestampMs >= sinceMs && timestampMs < untilMs;
  return scanned.map((dir) => ({
    ...dir,
    files: (dir.files ?? []).map((file) => {
      const activities = file.activities?.filter(
        (record) => record.dedupeKey !== null || inWindow(record.timestampMs),
      );
      return {
        ...file,
        records: file.records.filter(
          (record) => record.dedupeKey !== null || inWindow(record.timestampMs),
        ),
        ...(activities && activities.length > 0 ? { activities } : {}),
        malformedRecords: file.malformedRecords.filter(inWindow),
      };
    }),
  }));
}

// Only shared sessions need cross-file dedupe; per-file occurrence counts make other keys unique.
function sharedSessions(
  files: readonly ScannedFile[],
  providers: SharedSessionProviders,
): ReadonlySet<string> {
  const firstFile = new Map<string, number>();
  const shared = new Set<string>();
  for (const [index, file] of files.entries()) {
    let previous = "";
    for (const { provider, sessionId } of file.records) {
      if (!providers.has(provider) || sessionId === previous || sessionId.length === 0) continue;
      previous = sessionId;
      const first = firstFile.get(sessionId);
      if (first === undefined) firstFile.set(sessionId, index);
      else if (first !== index) shared.add(sessionId);
    }
  }
  return shared;
}

/** Keys a record of a shared session by its content, so copies in other files count once. */
function keyedByContent(
  file: ScannedFile,
  isShared: (record: UsageRecord) => boolean,
): UsageRecord[] {
  const occurrences = new Map<string, number>();
  return file.records.map((record) => {
    if (!isShared(record)) return record;
    // Repeated equal events within one file are separate requests and keep separate keys.
    const key = JSON.stringify([
      record.provider,
      record.sessionId,
      record.timestampMs,
      record.model,
      record.totals,
    ]);
    const occurrence = (occurrences.get(key) ?? 0) + 1;
    occurrences.set(key, occurrence);
    return { ...record, dedupeKey: `${key}:${occurrence}` };
  });
}

/** Adds every windowed record to `aggregator` in scan order and tallies each provider. */
export function countUsage(
  dirs: readonly ScannedDir[],
  aggregator: UsageAggregator,
  sharedProviders: SharedSessionProviders,
  onCounted?: (record: UsageRecord) => void,
): Map<UsageProvider, ProviderTally> {
  const shared = sharedSessions(
    dirs.flatMap((dir) => dir.files ?? []),
    sharedProviders,
  );
  const isShared = (record: UsageRecord) =>
    sharedProviders.has(record.provider) && shared.has(record.sessionId);
  const tallies = new Map<UsageProvider, ProviderTally>();
  for (const dir of dirs) {
    const tally = tallies.get(dir.provider) ?? {
      sessions: new Set(),
      scannedFiles: 0,
      malformed: 0,
    };
    tallies.set(dir.provider, tally);
    for (const file of dir.files ?? []) {
      tally.malformed += file.malformedRecords.length;
      if (file.records.length === 0) continue;
      tally.scannedFiles += 1;
      for (const record of keyedByContent(file, isShared)) {
        if (aggregator.add(record) && record.sessionId.length > 0) {
          tally.sessions.add(record.sessionId);
          onCounted?.(record);
        }
      }
    }
  }
  return tallies;
}

/** Adds every windowed activity record to `aggregator` in scan order. */
export function countActivity(
  dirs: readonly ScannedDir[],
  aggregator: ActivityAggregator,
): void {
  for (const dir of dirs) {
    for (const file of dir.files ?? []) {
      for (const activity of file.activities ?? []) {
        aggregator.add(activity);
      }
    }
  }
}

function sourceStatus(
  dirs: readonly ScannedDir[],
  unread: number,
  scannedFiles: number,
): ProviderSource["status"] {
  if (dirs.every((dir) => dir.files === null)) return "missing";
  return unread > 0 && scannedFiles === 0 ? "failed" : "ok";
}

function transcriptStoreId(dirs: readonly ScannedDir[]): string | undefined {
  const names = new Set(dirs.flatMap((dir) => dir.storeSessionNames ?? []));
  if (names.size === 0) return undefined;
  const sample = [...names].sort().slice(0, STORE_SAMPLE_SIZE);
  return createHash("sha256").update(JSON.stringify(sample)).digest("hex");
}

function unreadMessage(count: number): string {
  return `${count} path(s) could not be read; usage may be incomplete.`;
}

function malformedMessage(count: number): string {
  return `${count} malformed or inconsistent usage ${
    count === 1 ? "record was" : "records were"
  } skipped; usage may be incomplete.`;
}

function sourceMessage(unread: number, malformed: number): string | null {
  const messages = [
    ...(unread > 0 ? [unreadMessage(unread)] : []),
    ...(malformed > 0 ? [malformedMessage(malformed)] : []),
  ];
  return messages.length === 0 ? null : messages.join(" ");
}

/** `dirs` are the provider's scanned directories before windowing, so a missing one stays null. */
export function providerSource(
  provider: UsageProvider,
  dirs: readonly ScannedDir[],
  tally: ProviderTally | undefined,
): ProviderSource {
  const unread = dirs.reduce((sum, dir) => sum + dir.unreadPaths, 0);
  const malformed = tally?.malformed ?? 0;
  const scannedFiles = tally?.scannedFiles ?? 0;
  const storeId = transcriptStoreId(dirs);
  return {
    provider,
    status: sourceStatus(dirs, unread, scannedFiles),
    sessions: tally?.sessions.size ?? 0,
    scannedFiles,
    message: sourceMessage(unread, malformed),
    ...(storeId === undefined ? {} : { storeId }),
  };
}
