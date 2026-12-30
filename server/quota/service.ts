import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import type { AntigravityLoginLimits } from "../../shared/contracts/antigravityLimits.js";
import type { ClaudeLoginLimits } from "../../shared/contracts/claudeLimits.js";
import type {
  QuotaHistoryInput,
  QuotaHistoryOutput,
  QuotaSnapshotInput,
} from "../../shared/contracts/quota.js";
import type { AccountResetCredits } from "../../shared/contracts/resetCredits.js";
import { discoverCodexHomes } from "../codexHomes.js";
import type { ProviderConfigClient } from "../instanceHomes.js";
import { paseoHome } from "../paseoHome.js";
import {
  type FileFingerprint,
  keepRecent,
  scanCodexRolloutRateLimitsWithFingerprints,
} from "./codexRolloutQuota.js";
import {
  type CreditRedemptionMarker,
  emptyQuotaHistory,
  QuotaHistoryStore,
  type SqliteDatabaseSyncCtor,
} from "./historyStore.js";
import { antigravityLimitsToSnapshots, claudeLimitsToSnapshots } from "./normalize.js";

const DAY_MS = 24 * 60 * 60 * 1000;
const SCAN_COOLDOWN_MS = 5 * 60 * 1000;
const SCAN_RETRY_MS = 15 * 1000;
const STORE_RETRY_MS = 30 * 1000;
const PRUNE_INTERVAL_MS = 30 * 60 * 1000;
const MAX_KNOWN_ROLLOUTS = 4096;

export interface QuotaHistoryServiceOptions {
  readonly dbPath?: string;
  readonly environment?: NodeJS.ProcessEnv;
  readonly home?: string;
  /** Finds the Codex homes of configured provider instances for the passive scan. */
  readonly paseo?: ProviderConfigClient | undefined;
  readonly now?: () => number;
  readonly enablePassiveCodexScan?: boolean;
  readonly isEnabled?: () => boolean;
  readonly isPassiveCodexScanEnabled?: () => boolean;
  readonly getRetentionDays?: () => number | null;
  readonly onStorageError?: (error: unknown) => void;
  readonly loadSqlite?: () => SqliteDatabaseSyncCtor | null;
}

export interface QuotaHistoryService {
  readonly available: boolean;
  recordSnapshots(
    snapshots: readonly QuotaSnapshotInput[],
    creditRedeemed?: CreditRedemptionMarker,
  ): { recorded: number; resetsDetected: number };
  recordClaudeLimits(accounts: readonly ClaudeLoginLimits[]): void;
  recordAntigravityLimits(accounts: readonly AntigravityLoginLimits[]): void;
  recordCreditRedemption(marker: CreditRedemptionMarker): void;
  observeResetCredits(accounts: readonly AccountResetCredits[]): number;
  recheckCodexOwner(): Promise<void>;
  warmPassiveScan(days?: number): Promise<void>;
  getHistory(input?: QuotaHistoryInput): Promise<QuotaHistoryOutput>;
  close(): void;
}

export function defaultQuotaHistoryDbPath(
  environment: NodeJS.ProcessEnv = process.env,
  home: string = NodeOS.homedir(),
): string {
  return NodePath.join(paseoHome(environment, home), "token-tally", "quota-history.sqlite");
}

/**
 * Stores quota history and fills it from Codex rollouts. A database that cannot be opened or
 * written (read-only folder, corrupt file, no `node:sqlite`) leaves the history empty instead of
 * failing the plugin's start or its usage and limits answers.
 */
export function createQuotaHistoryService(
  options: QuotaHistoryServiceOptions = {},
): QuotaHistoryService {
  const { environment = process.env, home = NodeOS.homedir(), now = Date.now, paseo } = options;
  const { dbPath = defaultQuotaHistoryDbPath(environment, home), loadSqlite } = options;
  const isEnabled = options.isEnabled ?? (() => true);
  const scansRollouts =
    options.isPassiveCodexScanEnabled ?? (() => options.enablePassiveCodexScan ?? true);
  const mayScan = () => isEnabled() && scansRollouts();

  let store: QuotaHistoryStore | null = null;
  let isClosed = false;
  let nextStoreRetryAt = 0;
  let lastPrune: { atMs: number; retention: number | null | undefined } | null = null;

  const knownRollouts = new Map<string, FileFingerprint>();
  let running: { readonly days: number; readonly done: Promise<void> } | null = null;
  let queuedDays = 0;
  let scanned = { atMs: 0, days: 0 };
  let failures = 0;
  let nextScanRetryAt = 0;

  function openStore(): QuotaHistoryStore | null {
    const wasOpen = store !== null;
    const nowMs = now();
    if (!wasOpen && !isClosed && nowMs >= nextStoreRetryAt) {
      try {
        store = new QuotaHistoryStore({ path: dbPath, loadSqlite });
      } catch (error) {
        nextStoreRetryAt = nowMs + STORE_RETRY_MS;
        options.onStorageError?.(error);
      }
    }
    // On a Paseo host the default rollout may predate any known signed-in account.
    if (paseo && (!wasOpen || !scansRollouts())) store?.observeCodexHomes(null);
    return store;
  }

  openStore();

  function withStore<T>(fallback: T, use: (active: QuotaHistoryStore) => T): T {
    const active = openStore();
    if (active === null || !isEnabled()) return fallback;
    try {
      return use(active);
    } catch (error) {
      options.onStorageError?.(error);
      return fallback;
    }
  }

  function prune(
    active: QuotaHistoryStore,
    nowMs: number,
    retention = options.getRetentionDays?.(),
  ) {
    active.prune(nowMs, retention);
    lastPrune = { atMs: nowMs, retention };
    if (retention == null) return;
    // A longer retention must read the pruned days again.
    const days = Math.max(1, retention);
    scanned.days = Math.min(scanned.days, days);
    for (const [path, file] of knownRollouts) {
      const coveredSinceMs = Math.max(file.coveredSinceMs, nowMs - days * DAY_MS);
      knownRollouts.set(path, { ...file, coveredSinceMs });
    }
  }

  function pruneWhenDue(active: QuotaHistoryStore, nowMs: number): void {
    const isRecent =
      lastPrune !== null &&
      nowMs - lastPrune.atMs < PRUNE_INTERVAL_MS &&
      lastPrune.retention === options.getRetentionDays?.();
    if (!isRecent) prune(active, nowMs);
  }

  const recordSnapshots: QuotaHistoryService["recordSnapshots"] = (snapshots, creditRedeemed) =>
    withStore({ recorded: 0, resetsDetected: 0 }, (active) => {
      const result = active.recordSnapshots(snapshots, creditRedeemed);
      if (result.recorded > 0) pruneWhenDue(active, now());
      return result;
    });

  // A newly configured login can invalidate the owner before the next rollout scan.
  async function recheckCodexOwner(): Promise<void> {
    const active = store;
    if (!paseo || !active?.hasSingleCodexHome) return;
    const found = mayScan()
      ? await discoverCodexHomes({ environment, home, paseo }).catch(() => null)
      : null;
    const count = found?.complete ? found.homes.length : null;
    if (count !== 1) active.observeCodexHomes(count);
  }

  function delayNextScan(): void {
    failures += 1;
    const delayMs = SCAN_RETRY_MS * 2 ** Math.min(4, failures - 1);
    nextScanRetryAt = now() + Math.min(SCAN_COOLDOWN_MS, delayMs);
  }

  async function storeRollouts(active: QuotaHistoryStore, days: number, sinceMs: number) {
    const mayStore = () => store === active && mayScan();
    const found = await scanCodexRolloutRateLimitsWithFingerprints({
      environment,
      home,
      sinceMs,
      knownFiles: knownRollouts,
      paseo,
    });
    if (!mayStore()) return;
    active.observeCodexHomes(found.homeCount);
    if (found.snapshots.length > 0) await recheckCodexOwner();
    if (!mayStore()) return;

    const nowMs = now();
    const retention = options.getRetentionDays?.();
    const keptDays = retention == null ? Infinity : Math.max(1, retention);
    const keptSinceMs = Math.max(sinceMs, nowMs - keptDays * DAY_MS);
    const kept = found.snapshots.filter(({ capturedAtMs }) => capturedAtMs >= keptSinceMs);
    active.recordSnapshots(kept);
    if (retention != null) prune(active, nowMs, retention);
    else if (kept.length > 0) lastPrune = null;

    for (const path of knownRollouts.keys()) {
      if (!found.seenPaths.has(path)) knownRollouts.delete(path);
    }
    for (const [path, file] of found.scannedFingerprints) {
      const covered = { ...file, coveredSinceMs: keptSinceMs };
      keepRecent(knownRollouts, path, covered, MAX_KNOWN_ROLLOUTS);
    }
    if (found.hadReadErrors) {
      delayNextScan();
      return;
    }
    failures = 0;
    nextScanRetryAt = 0;
    scanned = { atMs: nowMs, days: Math.max(scanned.days, Math.min(days, keptDays)) };
  }

  /** Scans when it is due. Resolves with the running scan; a wider one follows it. */
  function scanRollouts(wantedDays: number, ignoreBackoff = false): Promise<void> {
    const active = openStore();
    if (active === null || !mayScan()) return Promise.resolve();
    const keptDays = Math.max(1, options.getRetentionDays?.() ?? Infinity);
    const days = Math.min(Math.max(30, Math.round(wantedDays)), keptDays);
    if (running !== null) {
      if (days > running.days) queuedDays = Math.max(queuedDays, days);
      return running.done;
    }
    const nowMs = now();
    const isFresh = days <= scanned.days && nowMs - scanned.atMs < SCAN_COOLDOWN_MS;
    if (isFresh || (!ignoreBackoff && nowMs < nextScanRetryAt)) return Promise.resolve();

    const scan = async () => {
      try {
        await storeRollouts(active, days, nowMs - days * DAY_MS);
      } catch (error) {
        if (paseo) active.observeCodexHomes(null);
        delayNextScan();
        options.onStorageError?.(error);
      } finally {
        const nextDays = queuedDays;
        running = null;
        queuedDays = 0;
        if (nextDays > 0) void scanRollouts(nextDays);
      }
    };
    running = { days, done: scan() };
    return running.done;
  }

  return {
    get available() {
      return openStore() !== null;
    },
    recordSnapshots,
    recordClaudeLimits(accounts) {
      recordSnapshots(claudeLimitsToSnapshots(accounts, now()));
    },
    recordAntigravityLimits(accounts) {
      recordSnapshots(antigravityLimitsToSnapshots(accounts, now()));
    },
    recordCreditRedemption(marker) {
      withStore(undefined, (active) => active.recordCreditRedemption(marker));
    },
    observeResetCredits: (accounts) =>
      withStore(0, (active) => active.observeResetCreditBalances(accounts, now())),
    recheckCodexOwner,
    warmPassiveScan: (days = 30) => scanRollouts(days, true),
    async getHistory(input = {}) {
      if (openStore() === null || !isEnabled()) return emptyQuotaHistory(now(), input);
      const scan = scanRollouts(input.days ?? 30);
      // Stored history is answered at once; only an empty database waits for its first scans.
      if (withStore(false, (active) => !active.hasAnySnapshots())) {
        await scan;
        while (running !== null) await running.done;
      }
      if (!input.provider || input.provider === "codex") await recheckCodexOwner();
      const nowMs = now();
      const history = withStore(null, (open) => {
        pruneWhenDue(open, nowMs);
        return open.queryHistory({ ...input, nowMs });
      });
      if (history === null) return emptyQuotaHistory(nowMs, input);
      return running === null ? history : { ...history, passiveScanPending: true };
    },
    close() {
      isClosed = true;
      try {
        store?.close();
      } catch {
        // The process is ending.
      }
      store = null;
    },
  };
}
