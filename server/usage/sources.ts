// Where each provider keeps its history on this machine.
import * as NodeFS from "node:fs/promises";
import * as NodePath from "node:path";

import type { UsageProvider } from "../../shared/contracts/usage.js";
import { antigravityHomes } from "../antigravityHomes.js";
import { claudeHistoryHomes, type ProviderConfigClient } from "../claudeHomes.js";
import { codexAccountHomes } from "../codexHomes.js";
import { exists, realPath } from "../files.js";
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
import { claudeUsageFormat } from "./claude.js";
import { codexSessionDirectories, codexUsageFormat } from "./codex.js";
import { copilotDirectory, copilotUsageFormat } from "./copilot.js";
import { readCursorToken, readCursorUsage, type CursorRead, type FetchApi } from "./cursor.js";
import { grokDirectories, grokUsageFormat } from "./grok.js";
import { museDirectories, museUsageFormat } from "./muse.js";
import { kiloRoots, opencodeRoots, readKiloUsage, readOpenCodeUsage } from "./opencode.js";
import { ompDirectories, ompUsageFormat, piDirectories, piUsageFormat } from "./pi.js";
import { isWithinDirectory } from "./projectRoots.js";
import type { TranscriptFormat } from "./records.js";
import type { ScanCache } from "./scanCache.js";
import { scanTranscriptDir, type ScannedDir } from "./transcriptScan.js";

export interface Machine {
  readonly environment: NodeJS.ProcessEnv;
  readonly home: string;
  /** Lists the accounts Paseo runs agents with; only the default homes are read without it. */
  readonly paseo?: ProviderConfigClient;
}

const realDirectories = async (dirs: readonly string[]): Promise<string[]> => [
  ...new Set(await Promise.all(dirs.map(realPath))),
];

export interface TranscriptSource {
  readonly format: TranscriptFormat<unknown>;
  readonly dir: string;
}

/** In a fixed order: the first copy of a duplicate decides its bucket. */
export async function transcriptSources(machine: Machine): Promise<TranscriptSource[]> {
  const { environment, home } = machine;
  const claudeHomes = await claudeHistoryHomes(machine);
  const codexHomes = await codexAccountHomes(machine);
  const directories: readonly (readonly [TranscriptFormat<unknown>, readonly string[]])[] = [
    [claudeUsageFormat, claudeHomes.map((dir) => NodePath.join(dir, "projects"))],
    [codexUsageFormat, codexHomes.flatMap(({ dir }) => codexSessionDirectories(dir))],
    [piUsageFormat, piDirectories(environment, home)],
    [ompUsageFormat, ompDirectories(environment, home)],
    [grokUsageFormat, grokDirectories(environment, home)],
    [museUsageFormat, museDirectories(environment, home)],
  ];
  const resolved = await Promise.all(
    directories.map(async ([format, dirs]) =>
      (await realDirectories(dirs)).map((dir) => ({ format, dir })),
    ),
  );
  // Saved Copilot transcripts are keyed below the path as named, so this one is not resolved.
  return [
    ...resolved.flat(),
    { format: copilotUsageFormat, dir: copilotDirectory(environment, home) },
  ];
}

/** Antigravity's data folders, with those of the profiles T3 Code runs its agents in. */
export async function antigravityDataDirs(machine: Machine): Promise<string[]> {
  const { environment, home } = machine;
  const homes = environment["ANTIGRAVITY_DATA_DIR"]?.trim() ? [] : await antigravityHomes(machine);
  const t3Profiles = NodePath.join(home, ".t3", "userdata", "providers", "antigravity");
  const t3Names = await NodeFS.readdir(t3Profiles).catch(() => []);
  return [
    ...antigravityRoots(environment, home),
    ...homes
      .filter(({ isDefault }) => !isDefault)
      .flatMap(({ geminiDir }) =>
        ["antigravity-cli", "antigravity"].map((name) => NodePath.join(geminiDir, name)),
      ),
    ...t3Names.map((name) => NodePath.join(t3Profiles, name, "antigravity-acp")),
  ];
}

export async function scanAntigravity(
  read: ReturnType<typeof createAntigravityReader>,
  dataDirs: readonly string[],
  windowStartMs: number,
): Promise<ScannedDir[]> {
  const dirs = await antigravityConversationDirs(dataDirs);
  const { files, errors } = await read(dirs, windowStartMs);
  return Promise.all(
    dirs.map(async (dir): Promise<ScannedDir> => {
      const unreadPaths = errors.filter((path) => isWithinDirectory(path, dir)).length;
      const found = files.filter((file) => file.root === dir);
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
  { environment, home }: Machine,
  dataDirs: readonly string[],
  windowStartMs: number,
  refresh: boolean,
): Promise<ScannedDir[]> {
  const dirs = await antigravityBrainDirs(dataDirs, environment, home);
  return Promise.all(
    dirs.map((dir) =>
      scanTranscriptDir(
        cache,
        antigravityTranscriptFormat,
        dir,
        windowStartMs,
        refresh,
        listAntigravityActivityFiles,
      ),
    ),
  );
}

async function scanStores(
  provider: UsageProvider,
  roots: readonly string[],
  readUsage: typeof readOpenCodeUsage,
  windowStartMs: number,
): Promise<ScannedDir[]> {
  const dirs = await realDirectories(roots);
  return Promise.all(
    dirs.map(async (dir): Promise<ScannedDir> => {
      const { files, missing, error } = await readUsage(dir, windowStartMs);
      return { provider, dir, files: missing ? null : files, unreadPaths: error ? 1 : 0 };
    }),
  );
}

export async function scanOpenCode(
  { environment, home }: Machine,
  windowStartMs: number,
): Promise<ScannedDir[]> {
  const opencode = opencodeRoots(environment, home);
  const kilo = kiloRoots(environment, home);
  return [
    ...(await scanStores("opencode", opencode, readOpenCodeUsage, windowStartMs)),
    ...(await scanStores("kilo", kilo, readKiloUsage, windowStartMs)),
  ];
}

const CURSOR_CACHE_MS = 5 * 60 * 1000;
const CURSOR_ERROR_CACHE_MS = 30 * 1000;

/** Cursor keeps no local history; its account usage is read from the dashboard and held for the interval read. */
export function createCursorScanner(fetchApi: FetchApi, now: () => number) {
  let last: { token: string; sinceMs: number; at: number; read: CursorRead } | undefined;
  const scanned = (files: ScannedDir["files"], unreadPaths = 0): ScannedDir[] => [
    { provider: "cursor", dir: "cursor", files, unreadPaths },
  ];
  return async (
    { environment, home }: Machine,
    windowStartMs: number,
    refresh: boolean,
  ): Promise<ScannedDir[]> => {
    const token = await readCursorToken(environment, home);
    if (token === null) return scanned(null);
    const at = now();
    let held = !refresh && last?.token === token ? last : undefined;
    const ok = held?.read.status === "ok";
    const sinceMs = Math.min(windowStartMs, held !== undefined && ok ? held.sinceMs : Infinity);
    const maxAgeMs = ok ? CURSOR_CACHE_MS : CURSOR_ERROR_CACHE_MS;
    if (held === undefined || at - held.at >= maxAgeMs || (ok && sinceMs < held.sinceMs)) {
      held = { token, sinceMs, at, read: await readCursorUsage(token, sinceMs, at, fetchApi) };
      last = held;
    }
    const { read } = held;
    if (read.status !== "ok") return scanned([], 1);
    return scanned([{ path: `cursor-account:${read.accountKey}`, records: read.records }]);
  };
}
