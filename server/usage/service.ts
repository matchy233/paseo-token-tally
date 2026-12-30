// Ported from T3 Code (MIT, Copyright (c) 2026 T3 Tools Inc.)
// Source: apps/server/src/usage/UsageService.ts, rewritten as plain async code.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import { performance } from "node:perf_hooks";

import type { PriceSettings } from "../../shared/contracts/settings.js";
import type {
  UsageProvider,
  UsageSummary,
  UsageSummaryInput,
} from "../../shared/contracts/usage.js";
import {
  loadAgentDirectory,
  type AgentDirectoryClient,
  type AgentInfo,
} from "../agentDirectory.js";
import type { ProviderConfigClient } from "../claudeHomes.js";
import { paseoHome, paseoProjectRoots, paseoWorktreeRoots } from "../paseoHome.js";
import { createActivityAggregator } from "./activity.js";
import { createUsageAggregator, type AttributionLookup } from "./aggregate.js";
import { createAntigravityReader, type DatabaseEntry } from "./antigravity.js";
import { antigravityTranscriptFormat } from "./antigravityActivity.js";
import { ANTIGRAVITY_CACHE_FILE_NAME, ANTIGRAVITY_CODEC } from "./antigravityCache.js";
import {
  agentProjectRoots,
  attribute,
  countSessions,
  type AttributionSession,
} from "./attribution.js";
import { CacheFile, sameEntries, type CacheCodec } from "./cacheFile.js";
import { claudeUsageFormat } from "./claude.js";
import { codexUsageFormat } from "./codex.js";
import { copilotUsageFormat } from "./copilot.js";
import type { FetchApi } from "./cursor.js";
import { grokUsageFormat } from "./grok.js";
import { holdFor } from "./hold.js";
import { providerRateModel, resolveModelAliases } from "./modelAliases.js";
import { museUsageFormat } from "./muse.js";
import { ompUsageFormat, piUsageFormat } from "./pi.js";
import { PresenceRecorder } from "./presence.js";
import { createOverrideRateTable, type RateTable } from "./pricing.js";
import {
  createProjectResolver,
  type ProjectMemory,
  type ProjectResolver,
} from "./projectResolver.js";
import { createProjectFinder } from "./projectRoots.js";
import { createRatesLoader, type FetchJson } from "./rates.js";
import { totalTokens, type DatedRecord, type TranscriptFormat } from "./records.js";
import { retainSinceMs, type HistorySettingsRead } from "./retention.js";
import {
  decodeScanCache,
  encodeScanCache,
  PREVIOUS_SCAN_CACHE_FILE_NAME,
  SCAN_CACHE_FILE_NAME,
  type ScanCache,
  type ScanState,
} from "./scanCache.js";
import {
  antigravityDataDirs,
  createCursorScanner,
  scanAntigravity,
  scanAntigravityActivity,
  scanOpenCode,
  transcriptSources,
  type Machine,
} from "./sources.js";
import { countActivity, countUsage, filesOf, providerSource, windowDirs } from "./tally.js";
import { scanTranscriptDir, type ScannedDir, type TranscriptFileLister } from "./transcriptScan.js";
import { listTranscriptFiles, type TranscriptListing } from "./transcripts.js";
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
const FORMATS = new Map(
  (
    [
      claudeUsageFormat,
      codexUsageFormat,
      piUsageFormat,
      ompUsageFormat,
      grokUsageFormat,
      museUsageFormat,
      copilotUsageFormat,
      antigravityTranscriptFormat,
    ] as readonly TranscriptFormat<unknown>[]
  ).map((format) => [format.provider, format]),
);
const HOLD_MS = 10_000;
const SHARED_SESSION_PROVIDERS = new Set(
  [...FORMATS.values()].flatMap((format) =>
    format.sharedSessionsAcrossFiles ? format.provider : [],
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

/** A Windows host reads the cwd of a session run in WSL as the folder it names there. */
const hostPath = (cwd: string | undefined): string | undefined =>
  cwd !== undefined && process.platform === "win32" ? windowsPathOfWsl(cwd) : cwd;

function workingFolders(lists: Iterable<readonly Pick<DatedRecord, "cwd">[]>): string[] {
  const cwds = new Set<string | undefined>();
  for (const records of lists) for (const { cwd } of records) cwds.add(cwd);
  return [...cwds].flatMap((cwd) => hostPath(cwd) ?? []);
}

/** Drops what is older than the retained history, and the projects no saved record names. */
function retainScanState(
  { files, projects }: ScanState,
  sinceMs: number,
  otherFolders: readonly string[],
): void {
  for (const [path, entry] of files) if (entry.mtimeMs < sinceMs) files.delete(path);
  const lists = [...files.values()].flatMap((entry) => [entry.records, entry.tailRecords]);
  const folders = [...workingFolders(lists), ...otherFolders];
  const kept = new Set(folders.map((folder) => NodePath.resolve(folder)));
  for (const path of projects.keys()) if (!kept.has(path)) projects.delete(path);
}

function attributionSessions(dirs: readonly ScannedDir[]): AttributionSession[] {
  const sessions = new Map<string, { sessionId: string; cwd?: string; parentSessionId?: string }>();
  for (const { records } of filesOf(dirs)) {
    for (const { sessionId, cwd, parentSessionId } of records) {
      let held = sessions.get(sessionId);
      if (held === undefined) sessions.set(sessionId, (held = { sessionId }));
      held.cwd ??= hostPath(cwd);
      held.parentSessionId ??= parentSessionId;
    }
  }
  return [...sessions.values()];
}

// A settings problem never blocks the summary; the table prices alone and the problem is reported.
async function activePrices(read: UsageServiceOptions["readPriceSettings"]) {
  let values: PriceSettings = { priceOverrides: {}, modelAliases: {} };
  let error: string | undefined;
  try {
    const settings = await read?.();
    if (settings?.status === "ready") values = settings.values;
    else error = settings?.error;
  } catch (cause) {
    error = cause instanceof Error ? cause.message : String(cause);
  }
  return {
    overrides: createOverrideRateTable(values.priceOverrides),
    aliases: resolveModelAliases(values.modelAliases),
    error,
  };
}

function rateModels(
  windowed: readonly ScannedDir[],
  overrides: RateTable,
  aliases: ReadonlyMap<string, string>,
): Set<string> {
  const models = new Set<string>();
  for (const { records } of filesOf(windowed)) {
    for (const { model, rateModel } of records) {
      if (!overrides.has(model.trim())) models.add(aliases.get(model) ?? rateModel ?? model);
    }
  }
  return models;
}

export function createUsageService(options: UsageServiceOptions): UsageService {
  const { dataDir, environment, home, now, holdMs = HOLD_MS } = options;
  const rates = createRatesLoader({
    cachePath: NodePath.join(dataDir, "litellm-rates.json"),
    fetchJson: options.fetchJson,
    now,
  });
  const cacheFile = new CacheFile(NodePath.join(dataDir, SCAN_CACHE_FILE_NAME), SCAN_CODEC, [
    NodePath.join(dataDir, PREVIOUS_SCAN_CACHE_FILE_NAME),
  ]);
  const antigravityFile = new CacheFile(
    NodePath.join(dataDir, ANTIGRAVITY_CACHE_FILE_NAME),
    ANTIGRAVITY_CODEC,
  );
  const scanCursor = createCursorScanner(options.fetchApi ?? fetch, now);
  const holdDirectory = holdFor<PaseoClient | undefined, Promise<Map<string, AgentInfo>>>(holdMs);
  const holdResolver = holdFor<ProjectMemory, ProjectResolver>(holdMs);
  const holdReader = holdFor<
    Map<string, DatabaseEntry>,
    ReturnType<typeof createAntigravityReader>
  >(Infinity);
  const listings = new Map<string, { readonly at: number; readonly listing: TranscriptListing }>();

  /** Holds each folder's whole listing, unless the window reaches past the time it was read. */
  const lister =
    (untilMs: number, refresh: boolean): TranscriptFileLister =>
    async (root, sinceMs, fileName) => {
      if (holdMs <= 0) return listTranscriptFiles(root, sinceMs, fileName);
      const key = `${root}\0${fileName ?? ""}`;
      const at = now();
      let held = listings.get(key);
      if (refresh || held === undefined || at - held.at >= holdMs || untilMs > held.at) {
        held = { at, listing: await listTranscriptFiles(root, 0, fileName) };
        if (held.listing.failedPaths === 0) listings.set(key, held);
        else listings.delete(key);
      }
      const { files, ...listing } = held.listing;
      return { ...listing, files: files.filter((file) => file.mtimeMs >= sinceMs) };
    };

  async function scanTranscripts(
    cache: ScanCache,
    machine: Machine,
    windowStartMs: number,
    untilMs: number,
    refresh: boolean,
  ): Promise<ScannedDir[]> {
    // Directories scan in order: the first copy of a duplicate decides its bucket.
    const scanned: ScannedDir[] = [];
    const listFiles = lister(untilMs, refresh);
    for (const { format, dir } of await transcriptSources(machine)) {
      scanned.push(await scanTranscriptDir(cache, format, dir, windowStartMs, refresh, listFiles));
    }
    scanned.push(...(await scanOpenCode(machine, windowStartMs)));
    scanned.push(...(await scanCursor(machine, windowStartMs, refresh)));
    return scanned;
  }

  async function scan(input: UsageSummaryInput, paseo?: PaseoClient): Promise<UsageSummary> {
    const startedAt = performance.now();
    const { timeZone, resolution, refresh = false } = input;
    const sinceMs = Date.parse(input.since);
    const untilMs = Date.parse(input.until);
    if (!(untilMs > sinceMs)) throw new Error("`until` must be after `since`.");
    const machine: Machine = { environment, home, paseo };
    const directoryReady = holdDirectory(paseo, () =>
      loadAgentDirectory(paseo, options.agentDirectoryFile),
    );
    const ratesReady = rates.ensure();
    // Attach handlers immediately so an early rejection before the later `await` never becomes unhandled.
    directoryReady.catch(() => undefined);
    ratesReady.catch(() => undefined);
    const windowStartMs = sinceMs - MTIME_SLACK_MS;
    const [state, databases] = await Promise.all([cacheFile.load(), antigravityFile.load()]);
    if (refresh) {
      databases.clear();
      listings.clear();
    }
    const { files: cache, projects: memory } = state;
    const read = holdReader(databases, () => createAntigravityReader(databases));
    const dataDirs = antigravityDataDirs(machine);
    // Antigravity has its own cache. Wait for all scans to settle before releasing the queue.
    const [transcripts, antigravity, antigravityActivity] = await Promise.allSettled([
      scanTranscripts(cache, machine, windowStartMs, untilMs, refresh),
      dataDirs.then((dirs) => scanAntigravity(read, dirs, windowStartMs)),
      dataDirs.then((dirs) =>
        scanAntigravityActivity(cache, machine, dirs, windowStartMs, refresh),
      ),
    ]);
    if (transcripts.status === "rejected") throw transcripts.reason;
    if (antigravity.status === "rejected") throw antigravity.reason;
    const scanned = [...transcripts.value, ...antigravity.value];
    const extraActivity =
      antigravityActivity.status === "fulfilled" ? antigravityActivity.value : [];
    const windowed = windowDirs(scanned, sinceMs, untilMs);

    const { overrides, aliases, error } = await activePrices(options.readPriceSettings);
    await ratesReady;
    await rates.refreshForUnlistedModels(rateModels(windowed, overrides, aliases));

    const paseoDir = paseoHome(environment, home);
    const projects = holdResolver(memory, () =>
      createProjectResolver({
        find: createProjectFinder(NodeFS, undefined, home),
        fs: NodeFS,
        memory,
        home,
        conventions: {
          paseoWorktrees: paseoWorktreeRoots(paseoDir, home),
          t3Home: NodePath.join(home, ".t3"),
        },
      }),
    );
    const directory = await directoryReady;
    const folders = new Set(attributionSessions(scanned).flatMap(({ cwd }) => cwd ?? []));
    projects.prime([...folders, ...agentProjectRoots(directory), ...paseoProjectRoots(paseoDir)]);
    const attributed = attribute(attributionSessions(windowed), directory, projects.resolve);
    for (const folder of folders) projects.remember(folder);

    const window = { timeZone, resolution, sinceMs, untilMs };
    const attributionOf: AttributionLookup = ({ sessionId }) =>
      attributed.sessions.get(sessionId) ?? { project: null, agent: null };
    const presence = input.sessionPresence
      ? { usage: new PresenceRecorder(window), tools: new PresenceRecorder(window) }
      : undefined;
    const usage = createUsageAggregator(
      {
        ...window,
        rates: rates.table(),
        priceOverrides: overrides,
        modelAliases: aliases,
        rateModel: providerRateModel,
      },
      attributionOf,
      presence && ((record) => presence.usage.add(record, totalTokens(record.totals))),
    );
    const activity = createActivityAggregator(
      window,
      attributionOf,
      presence &&
        (({ calls, errors, durationMs = 0, estOutputTokens = 0, ...record }) =>
          presence.tools.add(record, calls, errors + durationMs + estOutputTokens)),
    );
    const tallies = countUsage(windowed, usage, SHARED_SESSION_PROVIDERS);
    countActivity([...windowed, ...windowDirs(extraActivity, sinceMs, untilMs)], activity);
    const outsideSessions = countSessions(
      attributed,
      [...tallies.values()].flatMap((tally) => [...tally.sessions]),
    );
    const summary: UsageSummary = {
      readAt: new Date(now()).toISOString(),
      resolution,
      timeZone,
      buckets: usage.finish(),
      activityBuckets: activity.finish(),
      projects: Object.fromEntries(attributed.projects),
      agents: Object.fromEntries(attributed.agents),
      outsideSessions,
      ...(presence && {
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
    const retainSince = await retainSinceMs(now(), options.readHistorySettings);
    const antigravityFolders = workingFolders(
      [...databases.values()].map(({ data }) => data?.candidates.map(({ record }) => record) ?? []),
    );
    cacheFile.saveLater(state, (saved) => retainScanState(saved, retainSince, antigravityFolders));
    antigravityFile.saveLater(databases);
    return summary;
  }

  // One scan at a time: scans share the file cache.
  let queue: Promise<unknown> = Promise.resolve();
  const requests = new Set<{ paseo?: PaseoClient; key: string; result: Promise<UsageSummary> }>();
  return {
    readSummary(input, paseo) {
      // A request identical to one still waiting or running shares its scan.
      const key = JSON.stringify(input);
      for (const request of requests) {
        if (request.paseo === paseo && request.key === key) return request.result;
      }
      const request = { paseo, key, result: queue.then(() => scan(input, paseo)) };
      const done = () => requests.delete(request);
      requests.add(request);
      queue = request.result.then(done, done);
      return request.result;
    },
    flush: async () => {
      await Promise.all([cacheFile.flush(), antigravityFile.flush()]);
    },
  };
}
