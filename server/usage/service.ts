// Ported from T3 Code (MIT, Copyright (c) 2026 T3 Tools Inc.)
// Source: apps/server/src/usage/UsageService.ts, rewritten as plain async code.
import * as NodeFSSync from "node:fs";
import * as NodePath from "node:path";
import { performance } from "node:perf_hooks";

import { canonicalModel } from "../../shared/modelNames.js";
import type { PriceSettings } from "../../shared/priceSettings.js";
import type { UsageProvider, UsageSummary, UsageSummaryInput } from "../../shared/usage.js";
import {
  canonicalModelFilter,
  type UsageModelFilter,
} from "../../shared/usageFilterSettings.js";
import {
  loadAgentDirectory,
  type AgentDirectoryClient,
  type AgentInfo,
} from "../agentDirectory.js";
import { UsageAggregator } from "./aggregate.js";
import { attribute, countSessions, type AttributionSession } from "./attribution.js";
import { createAntigravityReader, type DatabaseEntry } from "./antigravity.js";
import { ANTIGRAVITY_CACHE_FILE_NAME, ANTIGRAVITY_CODEC } from "./antigravityCache.js";
import { CacheFile, sameEntries, type CacheCodec } from "./cacheFile.js";
import { claudeUsageFormat } from "./claude.js";
import { codexUsageFormat, recoverOrphanCodexForks } from "./codex.js";
import { copilotUsageFormat } from "./copilot.js";
import { createRatesLoader, type FetchJson } from "./rates.js";
import type { TranscriptFormat } from "./records.js";
import {
  decodeScanCache,
  encodeScanCache,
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
import { createProjectFinder } from "./projectRoots.js";
import { retainSinceMs, type HistorySettingsRead } from "./retention.js";
import {
  createCursorScanner,
  scanAntigravity,
  scanHermes,
  scanKilo,
  scanLmStudio,
  scanOpenCode,
  transcriptSources,
} from "./sources.js";
import type { ProviderConfigClient } from "../claudeHomes.js";
import { allowedProvidersFor, type UsageAccessRead } from "../usageAccess.js";
import { countUsage, providerSource, windowDirs } from "./tally.js";
import { scanTranscriptDir, type ScannedDir } from "./transcriptScan.js";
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
  "hermes",
  "lmstudio",
];
const TRANSCRIPT_FORMATS = [
  claudeUsageFormat,
  codexUsageFormat,
  piUsageFormat,
  ompUsageFormat,
  grokUsageFormat,
  museUsageFormat,
  copilotUsageFormat,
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
  /** How long saved transcript parses are kept, read on every summary; 92 days when absent. */
  readonly readHistorySettings?: () => Promise<HistorySettingsRead>;
  /** This machine's model include/exclude filter, read on every summary; none when absent. */
  readonly readFilterSettings?: () => Promise<FilterSettingsRead>;
  /** Per-provider usage access allowed by the user; absent allows every provider (unit tests). */
  readonly readAccessSettings?: () => Promise<UsageAccessRead>;
  /**
   * How long the agent directory and the project lookups are reused between requests; 10 s when
   * absent, 0 to look everything up again each time.
   */
  readonly holdMs?: number;
}

export type PriceSettingsRead =
  | { readonly status: "ready"; readonly values: PriceSettings }
  | { readonly status: "invalid"; readonly error: string };

export type FilterSettingsRead =
  | { readonly status: "ready"; readonly values: UsageModelFilter }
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
  for (const entry of files.values()) {
    for (const record of [...entry.records, ...entry.tailRecords]) {
      const cwd = hostPath(record.cwd);
      if (cwd !== undefined) yield cwd;
    }
  }
}

function* antigravityCwds(databases: ReadonlyMap<string, DatabaseEntry>): Generator<string> {
  for (const entry of databases.values()) {
    for (const candidate of entry.data?.candidates ?? []) {
      const cwd = hostPath(candidate.record.cwd);
      if (cwd !== undefined) yield cwd;
    }
  }
}

/** A Windows host reads the cwd of a session run in WSL as the folder it names there. */
const hostPath: (cwd: string | undefined) => string | undefined =
  process.platform === "win32"
    ? (cwd) => (cwd === undefined ? undefined : windowsPathOfWsl(cwd))
    : (cwd) => cwd;

function projectConventions(
  environment: Readonly<Record<string, string | undefined>>,
  home: string,
): ProjectConventions {
  const paseoHome = environment["PASEO_HOME"]?.trim() || NodePath.join(home, ".paseo");
  return {
    paseoWorktrees: NodePath.join(paseoHome, "worktrees"),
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

// T3 ignores an invalid usageModelFilter rather than blocking usage; do the same.
async function activeModelFilter(
  read: UsageServiceOptions["readFilterSettings"],
): Promise<UsageModelFilter | undefined> {
  if (read === undefined) return undefined;
  try {
    const settings = await read();
    return canonicalModelFilter(settings.status === "ready" ? settings.values : undefined);
  } catch {
    return undefined;
  }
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
          .map((record) => {
            const canonical = canonicalModel(record.provider, record.model);
            return (
              aliases.get(record.model) ??
              aliases.get(canonical) ??
              record.rateModel ??
              canonical
            );
          }),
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
  const cacheFile = new CacheFile(NodePath.join(options.dataDir, SCAN_CACHE_FILE_NAME), SCAN_CODEC);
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

  async function scanTranscripts(
    cache: ScanCache,
    windowStartMs: number,
    refresh: boolean,
    paseo: ProviderConfigClient | undefined,
    allowed: ReadonlySet<UsageProvider>,
  ): Promise<ScannedDir[]> {
    // Directories scan in order: the first copy of a duplicate decides its bucket.
    const scanned: ScannedDir[] = [];
    const sources = (await transcriptSources(options.environment, options.home, paseo)).filter(
      ({ format }) => allowed.has(format.provider),
    );
    for (const { format, dir } of sources) {
      scanned.push(await scanTranscriptDir(cache, format, dir, windowStartMs, refresh));
    }
    const extras: Promise<ScannedDir[]>[] = [];
    if (allowed.has("opencode")) {
      extras.push(scanOpenCode(options.environment, options.home, windowStartMs));
    }
    if (allowed.has("cursor")) {
      extras.push(scanCursor(options.environment, options.home, windowStartMs, refresh));
    }
    if (allowed.has("kilo")) {
      extras.push(scanKilo(options.environment, options.home, windowStartMs));
    }
    if (allowed.has("hermes")) {
      extras.push(scanHermes(options.environment, options.home, windowStartMs));
    }
    if (allowed.has("lmstudio")) {
      extras.push(scanLmStudio(options.environment, options.home, windowStartMs));
    }
    for (const group of await Promise.all(extras)) scanned.push(...group);
    const recovered = await recoverOrphanCodexForks(scanned, cache);
    if (recovered.size === 0) return scanned;
    return scanned.map((dir) => {
      if (dir.provider !== "codex" || dir.files === null) return dir;
      return {
        ...dir,
        files: dir.files.map((file) => {
          const records = recovered.get(file.path);
          return records === undefined ? file : { ...file, records: [...records, ...file.records] };
        }),
      };
    });
  }

  async function scan(
    input: UsageSummaryInput,
    paseo: PaseoClient | undefined,
  ): Promise<UsageSummary> {
    const startedAt = performance.now();
    const { sinceMs, untilMs } = parseWindow(input);
    const directoryReady = holdDirectory(paseo, () => loadAgentDirectory(paseo));
    const ratesReady = rates.ensure();
    const windowStartMs = sinceMs - MTIME_SLACK_MS;
    const refresh = input.refresh === true;
    const [state, databases] = await Promise.all([cacheFile.load(), antigravityFile.load()]);
    if (refresh) databases.clear();
    const read = createAntigravityReader(databases);
    const { files: cache, projects: projectMemory } = state;
    const allowed = await allowedProvidersFor(options.readAccessSettings);
    // Antigravity has its own cache. Wait for both scans to settle before releasing the queue.
    const [transcripts, antigravity] = await Promise.allSettled([
      scanTranscripts(cache, windowStartMs, refresh, paseo, allowed),
      allowed.has("antigravity")
        ? scanAntigravity(read, options.environment, options.home, windowStartMs)
        : Promise.resolve([]),
    ]);
    if (transcripts.status === "rejected") throw transcripts.reason;
    if (antigravity.status === "rejected") throw antigravity.reason;
    const scanned = [...transcripts.value, ...antigravity.value];
    const windowed = windowDirs(scanned, sinceMs, untilMs);

    const { overrides, aliases, error } = await activePrices(options.readPriceSettings);
    const modelFilter = await activeModelFilter(options.readFilterSettings);

    await ratesReady;
    await rates.refreshForUnlistedModels(rateModels(windowed, overrides, aliases));

    const projects = holdResolver(projectMemory, () =>
      createProjectResolver({
        find: createProjectFinder(),
        fs: NodeFSSync,
        memory: projectMemory,
        home: options.home,
        conventions: projectConventions(options.environment, options.home),
      }),
    );
    const directory = await directoryReady;
    const seen = attributionSessions(scanned).flatMap(({ cwd }) => (cwd === undefined ? [] : [cwd]));
    projects.prime([...seen, ...[...directory.values()].map((agent) => agent.projectRoot)]);
    const attributed = attribute(attributionSessions(windowed), directory, projects.resolve);
    for (const cwd of seen) projects.remember(cwd);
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
        ...(modelFilter === undefined ? {} : { modelFilter }),
      },
      (record) =>
        attributed.sessions.get(record.sessionId) ?? { project: null, agent: null },
    );
    const tallies = countUsage(windowed, aggregator, SHARED_SESSION_PROVIDERS);
    const counted = countSessions(
      attributed,
      [...tallies.values()].flatMap((tally) => [...tally.sessions]),
    );
    const summary: UsageSummary = {
      readAt: new Date(options.now()).toISOString(),
      resolution: input.resolution,
      timeZone: input.timeZone,
      buckets: aggregator.finish(),
      projects: counted.projects,
      agents: counted.agents,
      outsideSessions: counted.outsideSessions,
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
