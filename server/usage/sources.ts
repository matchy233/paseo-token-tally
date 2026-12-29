// Where each provider keeps its history on this machine.
import * as NodeFS from "node:fs/promises";
import * as NodePath from "node:path";

import {
  antigravityConversationDirs,
  antigravityRoots,
  type createAntigravityReader,
} from "./antigravity.js";
import {
  antigravityBrainDirs,
  antigravityTranscriptFormat,
  listAntigravityActivityFiles,
} from "./antigravityActivity.js";
import { antigravityHomes } from "../antigravityHomes.js";
import { claudeHistoryHomes, type ProviderConfigClient } from "../claudeHomes.js";
import { codexAccountHomes } from "../codexHomes.js";
import { claudeUsageFormat } from "./claude.js";
import { codexSessionDirectories, codexUsageFormat } from "./codex.js";
import { copilotDirectory, copilotUsageFormat } from "./copilot.js";
import { readCursorToken, readCursorUsage, type CursorRead, type FetchApi } from "./cursor.js";
import {
  kiloRoots,
  opencodeRoots,
  readKiloUsage,
  readOpenCodeUsage,
} from "./opencode.js";
import { grokDirectories, grokUsageFormat } from "./grok.js";
import { museDirectories, museUsageFormat } from "./muse.js";
import { ompDirectories, ompUsageFormat, piDirectories, piUsageFormat } from "./pi.js";
import type { TranscriptFormat } from "./records.js";
import type { ScanCache } from "./scanCache.js";
import { exists, isWithinDirectory, scanTranscriptDir, type ScannedDir } from "./transcriptScan.js";

async function realDirectories(dirs: readonly string[]): Promise<string[]> {
  const resolved = await Promise.all(dirs.map((dir) => NodeFS.realpath(dir).catch(() => dir)));
  return [...new Set(resolved)];
}

export interface TranscriptSource {
  readonly format: TranscriptFormat<unknown>;
  readonly dir: string;
}

/** Claude homes first, then Codex, Pi/OMP, Grok, Muse and Copilot; the first copy of a duplicate decides its bucket. */
export async function transcriptSources(
  environment: NodeJS.ProcessEnv,
  home: string,
  paseo?: ProviderConfigClient,
): Promise<TranscriptSource[]> {
  const claudeProjects = (await claudeHistoryHomes({ environment, home, paseo })).map((dir) =>
    NodePath.join(dir, "projects"),
  );
  const claude = await realDirectories(claudeProjects);
  const codexHomes = await codexAccountHomes({ environment, home, paseo });
  const codex = await realDirectories(
    codexHomes.flatMap(({ dir }) => codexSessionDirectories(dir)),
  );
  const pi = await realDirectories(piDirectories(environment, home));
  const omp = await realDirectories(ompDirectories(environment, home));
  const grok = await realDirectories(grokDirectories(environment, home));
  const muse = await realDirectories(museDirectories(environment, home));
  const copilot = [copilotDirectory(environment, home)];
  return [
    ...claude.map((dir) => ({ format: claudeUsageFormat as TranscriptFormat<unknown>, dir })),
    ...codex.map((dir) => ({ format: codexUsageFormat as TranscriptFormat<unknown>, dir })),
    ...pi.map((dir) => ({ format: piUsageFormat as TranscriptFormat<unknown>, dir })),
    ...omp.map((dir) => ({ format: ompUsageFormat as TranscriptFormat<unknown>, dir })),
    ...grok.map((dir) => ({ format: grokUsageFormat as TranscriptFormat<unknown>, dir })),
    ...muse.map((dir) => ({ format: museUsageFormat as TranscriptFormat<unknown>, dir })),
    ...copilot.map((dir) => ({ format: copilotUsageFormat as TranscriptFormat<unknown>, dir })),
  ];
}

/** T3 Code also counts the Antigravity profiles it runs agents in; read them when present. */
async function t3AntigravityProfiles(home: string): Promise<string[]> {
  const profiles = NodePath.join(home, ".t3", "userdata", "providers", "antigravity");
  const names = await NodeFS.readdir(profiles).catch(() => []);
  return names.map((name) => NodePath.join(profiles, name, "antigravity-acp"));
}

async function extraAntigravityRoots(
  environment: NodeJS.ProcessEnv,
  home: string,
  paseo?: ProviderConfigClient,
): Promise<string[]> {
  if (environment["ANTIGRAVITY_DATA_DIR"]?.trim()) return [];
  const discovered = await antigravityHomes({ environment, home, paseo });
  return discovered
    .filter((entry) => !entry.isDefault)
    .flatMap((entry) => [
      NodePath.join(entry.geminiDir, "antigravity-cli"),
      NodePath.join(entry.geminiDir, "antigravity"),
    ]);
}

export async function scanAntigravity(
  read: ReturnType<typeof createAntigravityReader>,
  environment: NodeJS.ProcessEnv,
  home: string,
  windowStartMs: number,
  paseo?: ProviderConfigClient,
): Promise<ScannedDir[]> {
  const roots = [
    ...antigravityRoots(environment, home),
    ...(await extraAntigravityRoots(environment, home, paseo)),
    ...(await t3AntigravityProfiles(home)),
  ];
  const dirs = await antigravityConversationDirs(roots);
  const { files, errors } = await read(dirs, windowStartMs);
  return Promise.all(
    dirs.map(async (dir): Promise<ScannedDir> => {
      const unreadPaths = errors.filter(
        (path) => path === dir || isWithinDirectory(path, dir),
      ).length;
      const found = files
        .filter((file) => file.root === dir)
        .map((file) => ({ path: file.path, records: file.records, malformedRecords: [] }));
      const missing = unreadPaths === 0 && !(await exists(dir));
      return {
        provider: "antigravity",
        dir,
        files: missing ? null : found,
        unreadPaths,
        storeSessionNames: found.map((file) => NodePath.basename(file.path, ".db")),
      };
    }),
  );
}

/** Scans Antigravity's brain conversation `transcript.jsonl` logs for tool and skill activity. */
export async function scanAntigravityActivity(
  cache: ScanCache,
  environment: NodeJS.ProcessEnv,
  home: string,
  windowStartMs: number,
  refresh: boolean,
  paseo?: ProviderConfigClient,
): Promise<ScannedDir[]> {
  const roots = [
    ...antigravityRoots(environment, home),
    ...(await extraAntigravityRoots(environment, home, paseo)),
    ...(await t3AntigravityProfiles(home)),
  ];
  const dirs = await antigravityBrainDirs(roots, environment, home);
  return Promise.all(
    dirs.map((dir) =>
      scanTranscriptDir(
        cache,
        antigravityTranscriptFormat as TranscriptFormat<unknown>,
        dir,
        windowStartMs,
        refresh,
        listAntigravityActivityFiles,
      ),
    ),
  );
}

/** OpenCode keeps messages in SQLite databases, and in one JSON file each in older versions. */
export async function scanOpenCode(
  environment: NodeJS.ProcessEnv,
  home: string,
  windowStartMs: number,
): Promise<ScannedDir[]> {
  const roots = await realDirectories(opencodeRoots(environment, home));
  return Promise.all(
    roots.map(async (dir): Promise<ScannedDir> => {
      const read = await readOpenCodeUsage(dir, windowStartMs);
      const files = read.files.map((file) => ({
        path: file.path,
        records: file.records,
        ...(file.activities?.length ? { activities: file.activities } : {}),
        malformedRecords: [],
      }));
      return {
        provider: "opencode",
        dir,
        files: read.missing ? null : files,
        unreadPaths: read.error ? 1 : 0,
      };
    }),
  );
}

/** Kilo Code stores messages in `kilo.db` with OpenCode's schema. */
export async function scanKilo(
  environment: NodeJS.ProcessEnv,
  home: string,
  windowStartMs: number,
): Promise<ScannedDir[]> {
  const roots = await realDirectories(kiloRoots(environment, home));
  return Promise.all(
    roots.map(async (dir): Promise<ScannedDir> => {
      const read = await readKiloUsage(dir, windowStartMs);
      const files = read.files.map((file) => ({
        path: file.path,
        records: file.records,
        ...(file.activities?.length ? { activities: file.activities } : {}),
        malformedRecords: [],
      }));
      return {
        provider: "kilo",
        dir,
        files: read.missing ? null : files,
        unreadPaths: read.error ? 1 : 0,
      };
    }),
  );
}

const CURSOR_CACHE_MS = 5 * 60 * 1000;
const CURSOR_ERROR_CACHE_MS = 30 * 1000;

/** Cursor keeps no local history; its account usage is read from the dashboard and cached by covered interval. */
export function createCursorScanner(fetchApi: FetchApi, now: () => number) {
  let cached: {
    token: string;
    coveredSinceMs: number;
    at: number;
    read: CursorRead;
  } | null = null;
  return async (
    environment: NodeJS.ProcessEnv,
    home: string,
    windowStartMs: number,
    refresh: boolean,
  ): Promise<ScannedDir[]> => {
    const token = await readCursorToken(environment, home);
    if (token === null) return [{ provider: "cursor", dir: "cursor", files: null, unreadPaths: 0 }];
    const currentMs = now();
    const ttlMs = cached?.read.status === "ok" ? CURSOR_CACHE_MS : CURSOR_ERROR_CACHE_MS;
    const validCache =
      !refresh &&
      cached !== null &&
      cached.token === token &&
      currentMs - cached.at < ttlMs &&
      (cached.read.status !== "ok" || windowStartMs >= cached.coveredSinceMs);
    if (!validCache) {
      const fetchSinceMs =
        !refresh && cached?.token === token && cached.read.status === "ok"
          ? Math.min(windowStartMs, cached.coveredSinceMs)
          : windowStartMs;
      cached = {
        token,
        coveredSinceMs: fetchSinceMs,
        at: now(),
        read: await readCursorUsage(token, fetchSinceMs, now(), fetchApi),
      };
    }
    const { read } = cached!;
    if (read.status !== "ok") {
      return [{ provider: "cursor", dir: "cursor", files: [], unreadPaths: 1 }];
    }
    const file = {
      path: `cursor-account:${read.accountKey}`,
      records: read.records,
      malformedRecords: [],
    };
    return [{ provider: "cursor", dir: "cursor", files: [file], unreadPaths: 0 }];
  };
}
