// Ported from T3 Code (MIT, Copyright (c) 2026 T3 Tools Inc.)
// Source: apps/server/src/usage/UsageService.ts, rewritten as plain async code.
import * as NodeFSSync from "node:fs";
import * as NodePath from "node:path";
import { performance } from "node:perf_hooks";

import type { PriceSettings } from "../../shared/contracts/settings.js";
import type { UsageProvider, UsageSummary, UsageSummaryInput } from "../../shared/contracts/usage.js";
import {
  loadAgentDirectory,
  type AgentDirectoryClient,
  type AgentInfo,
} from "../agentDirectory.js";
import { ActivityAggregator } from "./activity.js";
import { UsageAggregator } from "./aggregate.js";
import { antigravityTranscriptFormat } from "./antigravityActivity.js";
import {
  agentProjectRoots,
  attribute,
  countSessions,
  type AttributionSession,
} from "./attribution.js";
import { createAntigravityReader, type DatabaseEntry } from "./antigravity.js";
import { ANTIGRAVITY_CACHE_FILE_NAME, ANTIGRAVITY_CODEC } from "./antigravityCache.js";
import { CacheFile, sameEntries, type CacheCodec } from "./cacheFile.js";
import { claudeUsageFormat } from "./claude.js";
import { codexUsageFormat } from "./codex.js";
import { copilotUsageFormat } from "./copilot.js";
import { createRatesLoader, type FetchJson } from "./rates.js";
import type { TranscriptFormat } from "./records.js";
import {
  decodeScanCache,
  encodeScanCache,
  PREVIOUS_SCAN_CACHE_FILE_NAME,
  SCAN_CACHE_FILE_NAME,
  type ScanCache,
  type ScanState,
} from "./scanCache.js";
import type { FetchApi } from "./cursor.js";
import { grokUsageFormat } from "./grok.js";
import { providerRateModel, resolveModelAliases } from "./modelAliases.js";
import { museUsageFormat } from "./muse.js";
import { ompUsageFormat, piUsageFormat } from "./pi.js";
import { createOverrideRateTable, type RateTable } from "./pricing.js";
import { holdFor } from "./hold.js";
import {
  createProjectResolver,
  forgetProjects,
  type ProjectConventions,
  type ProjectMemory,
  type ProjectResolver,
} from "./projectResolver.js";
import { PresenceRecorder } from "./presence.js";
import { totalTokens } from "./records.js";
import { createProjectFinder } from "./projectRoots.js";
import { retainSinceMs, type HistorySettingsRead } from "./retention.js";
import {
  createCursorScanner,
  scanAntigravity,
  scanAntigravityActivity,
  scanKilo,
  scanOpenCode,
  transcriptSources,
} from "./sources.js";
import type { ProviderConfigClient } from "../claudeHomes.js";
import { countActivity, countUsage, providerSource, windowDirs } from "./tally.js";
import { scanTranscriptDir, type ScannedDir, type TranscriptFileLister } from "./transcriptScan.js";
import { listTranscriptFiles } from "./transcripts.js";
import { windowsPathOfWsl } from "./wslPath.js";

// mtime slack covers a transcript written just before the window opened and touched again inside it.
const MTIME_SLACK_MS = 36 * 60 * 60 * 1000;

// Providers join this list as their readers land.
const PROVIDERS: readonly UsageProvider[] = [
  "claude",
  "codex",
  "antigravity",
  "pi",
  "grok",
  "muse",
  "opencode",
  "cursor",
  "copilot",
  "omp",
  "kilo",
];
const TRANSCRIPT_FORMATS = [
  claudeUsageFormat,
  codexUsageFormat,
  piUsageFormat,
  ompUsageFormat,
  grokUsageFormat,
  museUsageFormat,
  copilotUsageFormat,
  antigravityTranscriptFormat,
] as readonly TranscriptFormat<unknown>[];
const FORMATS = new Map(TRANSCRIPT_FORMATS.map((format) => [format.provider, format]));
const HOLD_MS = 10_000;
const SHARED_SESSION_PROVIDERS = new Set(
  TRANSCRIPT_FORMATS.filter((format) => format.sharedSessionsAcrossFiles).map(
    (format) => format.provider,
  ),
);

export interface UsageServiceOptions {
  readonly home: string;
  readonly environment: NodeJS.ProcessEnv;
  /** Holds the rate table and the scan cache. */
  readonly dataDir: string;
  readonly fetchJson: FetchJson;
  /** Calls Cursor's dashboard; the global `fetch` when absent. */
  readonly fetchApi?: FetchApi;
  readonly now: () => number;
  /** This machine's price settings, read on every summary; none when absent. */
  readonly readPriceSettings?: () => Promise<PriceSettingsRead>;
  /** How long saved transcript parses are kept, read on every summary; 90 days when absent. */
  readonly readHistorySettings?: () => Promise<HistorySettingsRead>;
  /**
   * How long the agent directory and the project lookups are reused between requests; 10 s when
   * absent, 0 to look everything up again each time.
   */
  readonly holdMs?: number;
  /** Where the agent directory is saved after each listing and read back without a Paseo client. */
  readonly agentDirectoryFile?: string;
}

export type PriceSettingsRead =
  | { readonly status: "ready"; readonly values: PriceSettings }
  | { readonly status: "invalid"; readonly error: string };

type PaseoClient = AgentDirectoryClient & ProviderConfigClient;

export interface UsageService {
  readSummary(input: UsageSummaryInput, paseo?: PaseoClient): Promise<UsageSummary>;
  /** Resolves once the scan cache writes started by earlier summaries have finished. */
  flush(): Promise<void>;
}

const SCAN_CODEC: CacheCodec<ScanState> = {
  empty: () => ({ files: new Map(), projects: new Map() }),
  decode: (text) => decodeScanCache(text, FORMATS),
  encode: ({ files, projects }) => encodeScanCache(files, projects),
  copy: ({ files, projects }) => ({ files: new Map(files), projects: new Map(projects) }),
  same: (a, b) => sameEntries(a.files, b.files) && sameEntries(a.projects, b.projects),
};

/** Drops what is older than the retained history, and the projects no saved record names. */
function retainScanState(
  { files, projects }: ScanState,
  retainSinceMs: number,
  extraCwds: readonly string[],
): void {
  for (const [path, entry] of files) if (entry.mtimeMs < retainSinceMs) files.delete(path);
  forgetProjects(projects, [...cachedCwds(files), ...extraCwds]);
}

function* cachedCwds(files: ScanCache): Generator<string> {
  const seen = new Set<string>();
  for (const entry of files.values()) {
    for (const record of [...entry.records, ...entry.tailRecords]) {
      if (record.cwd === undefined || seen.has(record.cwd)) continue;
      seen.add(record.cwd);
      const cwd = hostPath(record.cwd);
      if (cwd !== undefined) yield cwd;
    }
  }
}

function* antigravityCwds(databases: ReadonlyMap<string, DatabaseEntry>): Generator<string> {
  const seen = new Set<string>();
  for (const entry of databases.values()) {
    for (const candidate of entry.data?.candidates ?? []) {
      const raw = candidate.record.cwd;
      if (raw === undefined || seen.has(raw)) continue;
      seen.add(raw);
      const cwd = hostPath(raw);
      if (cwd !== undefined) yield cwd;
    }
  }
}

/** A Windows host reads the cwd of a session run in WSL as the folder it names there. */
const hostPath: (cwd: string | undefined) => string | undefined =
  process.platform === "win32"
    ? (cwd) => (cwd === undefined ? undefined : windowsPathOfWsl(cwd))
    : (cwd) => cwd;

function paseoHomeDir(
  environment: Readonly<Record<string, string | undefined>>,
  home: string,
): string {
  return environment["PASEO_HOME"]?.trim() || NodePath.join(home, ".paseo");
}

function readJsonFile(path: string): unknown {
  try {
    return JSON.parse(NodeFSSync.readFileSync(path, "utf8"));
  } catch {
    return null;
  }
}

function resolveConfiguredWorktreesRoot(paseoHome: string, home: string): string | null {
  const parsed = readJsonFile(NodePath.join(paseoHome, "config.json"));
  if (typeof parsed !== "object" || parsed === null) return null;
  const worktrees = (parsed as { readonly worktrees?: unknown }).worktrees;
  if (typeof worktrees !== "object" || worktrees === null) return null;
  const raw = (worktrees as { readonly root?: unknown }).root;
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (trimmed.length === 0) return null;
  if (trimmed === "~") return home;
  if (trimmed.startsWith("~/") || trimmed.startsWith("~\\")) {
    return NodePath.join(home, trimmed.slice(2));
  }
  return NodePath.isAbsolute(trimmed)
    ? NodePath.resolve(trimmed)
    : NodePath.resolve(paseoHome, trimmed);
}

function readPaseoProjectRoots(paseoHome: string): string[] {
  const parsed = readJsonFile(NodePath.join(paseoHome, "projects", "projects.json"));
  if (!Array.isArray(parsed)) return [];
  const roots: string[] = [];
  for (const entry of parsed) {
    if (typeof entry !== "object" || entry === null) continue;
    const rootPath = (entry as { readonly rootPath?: unknown }).rootPath;
    if (typeof rootPath === "string" && rootPath.trim().length > 0) roots.push(rootPath.trim());
  }
  return roots;
}

function projectConventions(
  environment: Readonly<Record<string, string | undefined>>,
  home: string,
): ProjectConventions {
  const paseoHome = paseoHomeDir(environment, home);
  const defaultWorktrees = NodePath.join(paseoHome, "worktrees");
  const configured = resolveConfiguredWorktreesRoot(paseoHome, home);
  const paseoWorktrees =
    configured !== null && configured !== defaultWorktrees
      ? [configured, defaultWorktrees]
      : [defaultWorktrees];
  return {
    paseoWorktrees,
    t3Home: NodePath.join(home, ".t3"),
  };
}

function attributionSessions(dirs: readonly ScannedDir[]): AttributionSession[] {
  const sessions = new Map<
    string,
    { sessionId: string; cwd?: string; parentSessionId?: string }
  >();
  for (const dir of dirs) {
    for (const file of dir.files ?? []) {
      for (const record of file.records) {
        const held = sessions.get(record.sessionId);
        if (held === undefined) {
          sessions.set(record.sessionId, {
            sessionId: record.sessionId,
            cwd: hostPath(record.cwd),
            parentSessionId: record.parentSessionId,
          });
        } else {
          held.cwd ??= hostPath(record.cwd);
          held.parentSessionId ??= record.parentSessionId;
        }
      }
    }
  }
  return [...sessions.values()];
}

function parseWindow(input: UsageSummaryInput): { sinceMs: number; untilMs: number } {
  const sinceMs = Date.parse(input.since);
  const untilMs = Date.parse(input.until);
  if (!(untilMs > sinceMs)) throw new Error("`until` must be after `since`.");
  return { sinceMs, untilMs };
}

const NO_PRICE_SETTINGS = {
  status: "ready",
  values: { priceOverrides: {}, modelAliases: {} },
} as const satisfies PriceSettingsRead;

// A settings problem never blocks the summary; the table prices alone and the problem is reported.
async function readPriceSettings(
  read: UsageServiceOptions["readPriceSettings"],
): Promise<PriceSettingsRead> {
  if (read === undefined) return NO_PRICE_SETTINGS;
  try {
    return await read();
  } catch (error) {
    return { status: "invalid", error: error instanceof Error ? error.message : String(error) };
  }
}

interface ActivePrices {
  readonly overrides: RateTable;
  readonly aliases: ReadonlyMap<string, string>;
  readonly error?: string;
}

async function activePrices(read: UsageServiceOptions["readPriceSettings"]): Promise<ActivePrices> {
  const settings = await readPriceSettings(read);
  const { priceOverrides, modelAliases } =
    settings.status === "ready" ? settings.values : NO_PRICE_SETTINGS.values;
  return {
    overrides: createOverrideRateTable(priceOverrides),
    aliases: resolveModelAliases(modelAliases),
    ...(settings.status === "invalid" ? { error: settings.error } : {}),
  };
}

function rateModels(
  windowed: readonly ScannedDir[],
  overrides: RateTable,
  aliases: ReadonlyMap<string, string>,
): Set<string> {
  return new Set(
    windowed.flatMap((dir) =>
      (dir.files ?? []).flatMap((file) =>
        file.records
          .filter((record) => !overrides.has(record.model.trim()))
          .map((record) => aliases.get(record.model) ?? record.rateModel ?? record.model),
      ),
    ),
  );
}

export function createUsageService(options: UsageServiceOptions): UsageService {
  const rates = createRatesLoader({
    cachePath: NodePath.join(options.dataDir, "litellm-rates.json"),
    fetchJson: options.fetchJson,
    now: options.now,
  });
  const cacheFile = new CacheFile(NodePath.join(options.dataDir, SCAN_CACHE_FILE_NAME), SCAN_CODEC, [
    NodePath.join(options.dataDir, PREVIOUS_SCAN_CACHE_FILE_NAME),
  ]);
  const antigravityFile = new CacheFile(
    NodePath.join(options.dataDir, ANTIGRAVITY_CACHE_FILE_NAME),
    ANTIGRAVITY_CODEC,
  );
  const scanCursor = createCursorScanner(options.fetchApi ?? fetch, options.now);
  const holdMs = options.holdMs ?? HOLD_MS;
  const holdDirectory = holdFor<AgentDirectoryClient | undefined, Promise<Map<string, AgentInfo>>>(
    holdMs,
  );
  const holdResolver = holdFor<ProjectMemory, ProjectResolver>(holdMs);
  type DirectoryListing = Awaited<ReturnType<typeof listTranscriptFiles>>;
  const directoryListings = new Map<string, { at: number; listing: DirectoryListing }>();
  let antigravityReaderFor: {
    readonly databases: Map<string, DatabaseEntry>;
    readonly read: ReturnType<typeof createAntigravityReader>;
  } | null = null;

  function antigravityReader(databases: Map<string, DatabaseEntry>) {
    if (antigravityReaderFor?.databases !== databases) {
      antigravityReaderFor = { databases, read: createAntigravityReader(databases) };
    }
    return antigravityReaderFor.read;
  }

  function makeDiscoveryLister(untilMs: number, refresh: boolean): TranscriptFileLister {
    return async (root, sinceMs, fileName) => {
      const key = `${root}\0${fileName ?? ""}`;
      const currentMs = options.now();
      const cached = directoryListings.get(key);
      if (
        !refresh &&
        holdMs > 0 &&
        cached !== undefined &&
        currentMs - cached.at < holdMs &&
        untilMs <= cached.at
      ) {
        return {
          files: cached.listing.files.filter((file) => file.mtimeMs >= sinceMs),
          walked: cached.listing.walked,
          failedPaths: cached.listing.failedPaths,
        };
      }
      if (holdMs > 0) {
        const full = await listTranscriptFiles(root, 0, fileName);
        if (full.failedPaths === 0) {
          directoryListings.set(key, { at: currentMs, listing: full });
        } else {
          directoryListings.delete(key);
        }
        return {
          files: full.files.filter((file) => file.mtimeMs >= sinceMs),
          walked: full.walked,
          failedPaths: full.failedPaths,
        };
      }
      return listTranscriptFiles(root, sinceMs, fileName);
    };
  }

  async function scanTranscripts(
    cache: ScanCache,
    windowStartMs: number,
    untilMs: number,
    refresh: boolean,
    paseo: ProviderConfigClient | undefined,
  ): Promise<ScannedDir[]> {
    // Directories scan in order: the first copy of a duplicate decides its bucket.
    const scanned: ScannedDir[] = [];
    const listFiles = makeDiscoveryLister(untilMs, refresh);
    const sources = await transcriptSources(options.environment, options.home, paseo);
    for (const { format, dir } of sources) {
      scanned.push(await scanTranscriptDir(cache, format, dir, windowStartMs, refresh, listFiles));
    }
    scanned.push(...(await scanOpenCode(options.environment, options.home, windowStartMs)));
    scanned.push(...(await scanKilo(options.environment, options.home, windowStartMs)));
    scanned.push(...(await scanCursor(options.environment, options.home, windowStartMs, refresh)));
    return scanned;
  }

  async function scan(
    input: UsageSummaryInput,
    paseo: PaseoClient | undefined,
  ): Promise<UsageSummary> {
    const startedAt = performance.now();
    const { sinceMs, untilMs } = parseWindow(input);
    const directoryReady = holdDirectory(paseo, () =>
      loadAgentDirectory(paseo, options.agentDirectoryFile),
    );
    const ratesReady = rates.ensure();
    // Attach handlers immediately so an early rejection before the later `await` never becomes unhandled.
    directoryReady.catch(() => undefined);
    ratesReady.catch(() => undefined);
    const windowStartMs = sinceMs - MTIME_SLACK_MS;
    const refresh = input.refresh === true;
    const [state, databases] = await Promise.all([cacheFile.load(), antigravityFile.load()]);
    if (refresh) {
      databases.clear();
      directoryListings.clear();
    }
    const read = antigravityReader(databases);
    const { files: cache, projects: projectMemory } = state;
    // Antigravity has its own cache. Wait for all scans to settle before releasing the queue.
    const [transcripts, antigravity, antigravityActivity] = await Promise.allSettled([
      scanTranscripts(cache, windowStartMs, untilMs, refresh, paseo),
      scanAntigravity(read, options.environment, options.home, windowStartMs, paseo),
      scanAntigravityActivity(cache, options.environment, options.home, windowStartMs, refresh, paseo),
    ]);
    if (transcripts.status === "rejected") throw transcripts.reason;
    if (antigravity.status === "rejected") throw antigravity.reason;
    const scanned = [...transcripts.value, ...antigravity.value];
    const extraActivity =
      antigravityActivity.status === "fulfilled" ? antigravityActivity.value : [];
    const windowed = windowDirs(scanned, sinceMs, untilMs);
    const windowedExtraActivity = windowDirs(extraActivity, sinceMs, untilMs);

    const { overrides, aliases, error } = await activePrices(options.readPriceSettings);

    await ratesReady;
    await rates.refreshForUnlistedModels(rateModels(windowed, overrides, aliases));

    const projects = holdResolver(projectMemory, () =>
      createProjectResolver({
        find: createProjectFinder(NodeFSSync, undefined, options.home),
        fs: NodeFSSync,
        memory: projectMemory,
        home: options.home,
        conventions: projectConventions(options.environment, options.home),
      }),
    );
    const directory = await directoryReady;
    const seen = attributionSessions(scanned).flatMap(({ cwd }) => (cwd === undefined ? [] : [cwd]));
    const paseoRoots = readPaseoProjectRoots(paseoHomeDir(options.environment, options.home));
    projects.prime([
      ...seen,
      ...agentProjectRoots(directory),
      ...paseoRoots,
    ]);
    const attributed = attribute(attributionSessions(windowed), directory, projects.resolve);
    for (const cwd of seen) projects.remember(cwd);
    const presence =
      input.sessionPresence === true
        ? {
            usage: new PresenceRecorder(input.timeZone, input.resolution),
            tools: new PresenceRecorder(input.timeZone, input.resolution),
          }
        : undefined;
    const aggregator = new UsageAggregator(
      {
        timeZone: input.timeZone,
        resolution: input.resolution,
        sinceMs,
        untilMs,
        rates: rates.table(),
        priceOverrides: overrides,
        modelAliases: aliases,
        rateModel: providerRateModel,
      },
      (record) =>
        attributed.sessions.get(record.sessionId) ?? { project: null, agent: null },
      presence && ((record) => presence.usage.add(record, totalTokens(record.totals))),
    );
    const activityAggregator = new ActivityAggregator(
      {
        timeZone: input.timeZone,
        resolution: input.resolution,
        sinceMs,
        untilMs,
      },
      (record) =>
        attributed.sessions.get(record.sessionId) ?? { project: null, agent: null },
      presence &&
        (({ calls, errors, durationMs = 0, estOutputTokens = 0, ...record }) =>
          presence.tools.add(record, calls, errors + durationMs + estOutputTokens)),
    );
    const tallies = countUsage(windowed, aggregator, SHARED_SESSION_PROVIDERS);
    countActivity([...windowed, ...windowedExtraActivity], activityAggregator);
    const buckets = aggregator.finish();
    const activityBuckets = activityAggregator.finish();
    const counted = countSessions(
      attributed,
      [...tallies.values()].flatMap((tally) => [...tally.sessions]),
    );
    const summary: UsageSummary = {
      readAt: new Date(options.now()).toISOString(),
      resolution: input.resolution,
      timeZone: input.timeZone,
      buckets,
      activityBuckets,
      projects: counted.projects,
      agents: counted.agents,
      outsideSessions: counted.outsideSessions,
      ...(presence === undefined
        ? {}
        : {
            sessionPresence: presence.usage
              .finish(attributed.sessions)
              .map(({ amounts, results: _, ...session }) => ({ ...session, tokens: amounts })),
            toolPresence: presence.tools
              .finish(attributed.sessions)
              .map(({ amounts, ...session }) => ({ ...session, calls: amounts })),
          }),
      sources: PROVIDERS.map((provider) =>
        providerSource(
          provider,
          scanned.filter((dir) => dir.provider === provider),
          tallies.get(provider),
        ),
      ),
      pricing: {
        ...rates.info(),
        overrides: overrides.size,
        aliases: aliases.size,
        ...(error === undefined ? {} : { overridesError: error }),
      },
      scanDurationMs: Math.max(0, Math.round(performance.now() - startedAt)),
    };
    const retainSince = await retainSinceMs(options.now(), options.readHistorySettings);
    const keptAntigravityCwds = [...antigravityCwds(databases)];
    cacheFile.saveLater(state, (saved) => retainScanState(saved, retainSince, keptAntigravityCwds));
    antigravityFile.saveLater(databases);
    return summary;
  }

  // One scan at a time: scans share the file cache.
  let queue: Promise<unknown> = Promise.resolve();
  // A request identical to one still waiting or running shares its scan.
  const inflight = new Map<PaseoClient | undefined, Map<string, Promise<UsageSummary>>>();
  return {
    readSummary(input, paseo) {
      const pending = inflight.get(paseo) ?? new Map<string, Promise<UsageSummary>>();
      inflight.set(paseo, pending);
      const key = JSON.stringify(input);
      const shared = pending.get(key);
      if (shared !== undefined) return shared;
      const result = queue.then(() => scan(input, paseo));
      queue = result.catch(() => undefined);
      pending.set(key, result);
      const done = () => {
        pending.delete(key);
        if (pending.size === 0) inflight.delete(paseo);
      };
      result.then(done, done);
      return result;
    },
    flush: async () => {
      await Promise.all([cacheFile.flush(), antigravityFile.flush()]);
    },
  };
}
