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
  scanCodexRolloutRateLimitsWithFingerprints,
} from "./codexRolloutQuota.js";
import {
  type CreditRedemptionMarker,
  defaultBucketHoursForDays,
  QuotaHistoryStore,
  type SqliteDatabaseSyncCtor,
} from "./historyStore.js";
import { antigravityLimitsToSnapshots, claudeLimitsToSnapshots } from "./normalize.js";

export { antigravityLimitsToSnapshots, claudeLimitsToSnapshots } from "./normalize.js";

const PASSIVE_SCAN_COOLDOWN_MS = 5 * 60 * 1000;
const PASSIVE_SCAN_FAILURE_BACKOFF_MS = 15 * 1000;
const STORE_INIT_RETRY_MS = 30 * 1000;
const PRUNE_INTERVAL_MS = 30 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_KNOWN_ROLLOUT_FILES = 4096;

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

function emptyHistory(nowMs: number, input: QuotaHistoryInput): QuotaHistoryOutput {
  const days = Math.max(1, Math.min(90, Math.round(input.days ?? 30)));
  const rawBucketHours = input.bucketHours ?? defaultBucketHoursForDays(days);
  const bucketMinutes =
    input.bucketMinutes !== undefined
      ? Math.max(5, Math.min(1440, Math.round(input.bucketMinutes)))
      : rawBucketHours * 60;
  const bucketHours = Math.max(1, Math.round(bucketMinutes / 60));
  return {
    generatedAt: new Date(nowMs).toISOString(),
    days,
    bucketHours,
    bucketMinutes,
    series: [],
  };
}

/**
 * Quota history persistence service with fail-open degradation: if SQLite cannot be opened
 * or written (e.g. read-only directory, corrupt DB, or runtime lacking `node:sqlite`),
 * calls degrade gracefully instead of crashing plugin initialization or Usage/Limits RPCs.
 */
export function createQuotaHistoryService(
  options: QuotaHistoryServiceOptions = {},
): QuotaHistoryService {
  const environment = options.environment ?? process.env;
  const home = options.home ?? NodeOS.homedir();
  const now = options.now ?? Date.now;
  const dbPath = options.dbPath ?? defaultQuotaHistoryDbPath(environment, home);
  const enablePassiveCodexScan = options.enablePassiveCodexScan ?? true;
  const isEnabled = options.isEnabled ?? (() => true);
  const isPassiveCodexScanEnabled =
    options.isPassiveCodexScanEnabled ?? (() => enablePassiveCodexScan);
  const getRetentionDays = options.getRetentionDays;
  const onStorageError = options.onStorageError;

  let store: QuotaHistoryStore | null = null;
  let closed = false;
  let nextStoreRetryAt = 0;

  function ensureStore(): QuotaHistoryStore | null {
    if (closed) return null;
    if (store !== null) {
      if (options.paseo && !isPassiveCodexScanEnabled()) store.observeCodexHomes(null);
      return store;
    }
    const currentMs = now();
    if (nextStoreRetryAt > 0 && currentMs < nextStoreRetryAt) return null;
    try {
      store = new QuotaHistoryStore(
        options.loadSqlite ? { path: dbPath, loadSqlite: options.loadSqlite } : dbPath,
      );
      // On a Paseo host the default rollout may predate any known signed-in account.
      if (options.paseo) store.observeCodexHomes(null);
      nextStoreRetryAt = 0;
      return store;
    } catch (error) {
      onStorageError?.(error);
      store = null;
      nextStoreRetryAt = currentMs + STORE_INIT_RETRY_MS;
      return null;
    }
  }

  ensureStore();

  // A newly configured login can invalidate the owner before the next rollout scan.
  async function recheckCodexOwner(): Promise<void> {
    const active = store;
    if (!options.paseo || !active?.hasSingleCodexHome) return;
    if (!isEnabled() || !isPassiveCodexScanEnabled()) {
      active.observeCodexHomes(null);
      return;
    }
    try {
      const { homes, complete } = await discoverCodexHomes({ environment, home, paseo: options.paseo });
      if (!complete || homes.length !== 1) active.observeCodexHomes(complete ? homes.length : null);
    } catch {
      active.observeCodexHomes(null);
    }
  }

  let lastPassiveScanCompletedAt = 0;
  let lastPassiveScanDays = 0;
  let consecutivePassiveScanFailures = 0;
  let passiveScanBackoffUntil = 0;
  let inFlightPassiveScan: Promise<void> | null = null;
  let inFlightTargetDays = 0;
  let queuedWiderDays = 0;
  let lastPruneAt = 0;
  let lastPruneRetention: number | null | undefined = undefined;
  const knownRolloutFiles = new Map<string, FileFingerprint>();

  function recordPassiveScanFailure(atMs: number): void {
    consecutivePassiveScanFailures += 1;
    const backoffMs = Math.min(
      PASSIVE_SCAN_COOLDOWN_MS,
      PASSIVE_SCAN_FAILURE_BACKOFF_MS * 2 ** Math.min(4, consecutivePassiveScanFailures - 1),
    );
    passiveScanBackoffUntil = atMs + backoffMs;
  }

  function clearPassiveScanFailure(): void {
    consecutivePassiveScanFailures = 0;
    passiveScanBackoffUntil = 0;
  }

  function clampFingerprintCoverage(cutoffMs: number, retentionDays: number): void {
    const clampedDays = Math.max(1, Math.round(retentionDays));
    if (lastPassiveScanDays > clampedDays) {
      lastPassiveScanDays = clampedDays;
    }
    for (const [filePath, fp] of knownRolloutFiles) {
      if (fp.coveredSinceMs < cutoffMs) {
        knownRolloutFiles.set(filePath, {
          mtimeMs: fp.mtimeMs,
          size: fp.size,
          coveredSinceMs: cutoffMs,
        });
      }
    }
  }

  function publishFingerprints(
    scannedFingerprints: ReadonlyMap<string, FileFingerprint>,
    seenPaths: ReadonlySet<string>,
    minCoveredSinceMs: number,
  ): void {
    // Reconcile vanished files first so deleted rollouts do not pin stale cache slots.
    for (const existingPath of knownRolloutFiles.keys()) {
      if (!seenPaths.has(existingPath)) {
        knownRolloutFiles.delete(existingPath);
      }
    }
    for (const [filePath, fp] of scannedFingerprints) {
      const clampedFp: FileFingerprint =
        fp.coveredSinceMs < minCoveredSinceMs
          ? { mtimeMs: fp.mtimeMs, size: fp.size, coveredSinceMs: minCoveredSinceMs }
          : fp;
      if (knownRolloutFiles.has(filePath)) {
        knownRolloutFiles.delete(filePath);
      } else if (knownRolloutFiles.size >= MAX_KNOWN_ROLLOUT_FILES) {
        const oldestKey = knownRolloutFiles.keys().next().value;
        if (oldestKey !== undefined) knownRolloutFiles.delete(oldestKey);
      }
      knownRolloutFiles.set(filePath, clampedFp);
    }
  }

  function schedulePassiveCodexScan(
    days: number,
    opts?: { readonly bypassFailureBackoff?: boolean },
  ): Promise<void> {
    const activeStore = ensureStore();
    if (!isEnabled() || !isPassiveCodexScanEnabled() || activeStore === null) {
      return Promise.resolve();
    }
    const requestedDays = Math.max(30, Math.round(days));
    const initialRetention = getRetentionDays?.();
    const effectiveScanDays =
      initialRetention == null
        ? requestedDays
        : Math.min(requestedDays, Math.max(1, initialRetention));

    if (inFlightPassiveScan !== null) {
      // Queue a follow-up wider pass if a narrower scan is currently in flight.
      if (effectiveScanDays > inFlightTargetDays) {
        queuedWiderDays = Math.max(queuedWiderDays, effectiveScanDays);
      }
      return inFlightPassiveScan;
    }

    const currentMs = now();
    if (
      !opts?.bypassFailureBackoff &&
      passiveScanBackoffUntil > 0 &&
      currentMs < passiveScanBackoffUntil
    ) {
      return Promise.resolve();
    }

    if (
      lastPassiveScanCompletedAt > 0 &&
      currentMs - lastPassiveScanCompletedAt < PASSIVE_SCAN_COOLDOWN_MS &&
      effectiveScanDays <= lastPassiveScanDays
    ) {
      return Promise.resolve();
    }

    inFlightTargetDays = effectiveScanDays;
    let scanPromise: Promise<void> | null = null;
    scanPromise = (async () => {
      try {
        const sinceMs = currentMs - effectiveScanDays * DAY_MS;

        const scanResult = await scanCodexRolloutRateLimitsWithFingerprints({
          environment,
          home,
          sinceMs,
          knownFiles: knownRolloutFiles,
          paseo: options.paseo,
        });

        // Re-verify service/settings state immediately before committing to SQLite so
        // mid-flight shutdown or disabling passive scan/history never persists snapshots.
        if (store !== activeStore || !isEnabled() || !isPassiveCodexScanEnabled()) return;

        activeStore.observeCodexHomes(scanResult.homeCount);
        if (scanResult.snapshots.length > 0) await recheckCodexOwner();
        if (store !== activeStore || !isEnabled() || !isPassiveCodexScanEnabled()) return;
        const commitNowMs = now();
        const currentRetention = getRetentionDays?.();
        const retentionCutoffMs =
          currentRetention == null
            ? null
            : commitNowMs - Math.max(1, currentRetention) * DAY_MS;
        const persistable =
          retentionCutoffMs === null
            ? scanResult.snapshots
            : scanResult.snapshots.filter((snap) => snap.capturedAtMs >= retentionCutoffMs);

        if (persistable.length > 0) {
          activeStore.recordSnapshots(persistable);
        }
        // Apply retention immediately after background ingestion and keep prune throttle coherent.
        if (currentRetention != null) {
          activeStore.prune(commitNowMs, currentRetention);
          lastPruneAt = commitNowMs;
          lastPruneRetention = currentRetention;
        } else if (persistable.length > 0) {
          lastPruneAt = 0;
        }

        // Clamp published fingerprints to the actual persisted cutoff so mid-flight retention
        // narrowing never overstates what was durably stored in SQLite.
        const persistedSinceMs =
          retentionCutoffMs === null ? sinceMs : Math.max(sinceMs, retentionCutoffMs);
        publishFingerprints(scanResult.scannedFingerprints, scanResult.seenPaths, persistedSinceMs);
        if (currentRetention != null && retentionCutoffMs !== null) {
          clampFingerprintCoverage(retentionCutoffMs, currentRetention);
        }

        const committedScanDays =
          currentRetention == null
            ? effectiveScanDays
            : Math.min(effectiveScanDays, Math.max(1, currentRetention));
        if (!scanResult.hadReadErrors) {
          clearPassiveScanFailure();
          lastPassiveScanCompletedAt = commitNowMs;
          lastPassiveScanDays = Math.max(lastPassiveScanDays, committedScanDays);
        } else {
          recordPassiveScanFailure(commitNowMs);
        }
      } catch (error) {
        // Passive backfill is best-effort and must never fail history reads or advance fingerprints.
        if (options.paseo) activeStore.observeCodexHomes(null);
        // Back off retries so persistent storage failures terminate client polling instead of looping.
        recordPassiveScanFailure(now());
        onStorageError?.(error);
      } finally {
        if (inFlightPassiveScan === scanPromise) {
          inFlightPassiveScan = null;
          inFlightTargetDays = 0;
          const nextDays = queuedWiderDays;
          queuedWiderDays = 0;
          const canChainNext =
            nextDays > 0 &&
            store === activeStore &&
            isEnabled() &&
            isPassiveCodexScanEnabled() &&
            (passiveScanBackoffUntil === 0 || now() >= passiveScanBackoffUntil);
          if (canChainNext) {
            void schedulePassiveCodexScan(nextDays);
          }
        }
      }
    })();

    inFlightPassiveScan = scanPromise;
    return scanPromise;
  }

  function hasPendingPassiveScan(): boolean {
    return inFlightPassiveScan !== null || queuedWiderDays > 0;
  }

  function maybePrune(currentMs: number): void {
    if (store === null) return;
    const retention = getRetentionDays?.();
    if (
      lastPruneAt > 0 &&
      currentMs - lastPruneAt < PRUNE_INTERVAL_MS &&
      retention === lastPruneRetention
    ) {
      return;
    }
    store.prune(currentMs, retention);
    if (retention !== null && retention !== undefined) {
      const clampedDays = Math.max(1, Math.round(retention));
      clampFingerprintCoverage(currentMs - clampedDays * DAY_MS, clampedDays);
    }
    lastPruneAt = currentMs;
    lastPruneRetention = retention;
  }

  return {
    recheckCodexOwner,
    get available() {
      return ensureStore() !== null;
    },
    recordSnapshots(snapshots, creditRedeemed) {
      const activeStore = ensureStore();
      if (activeStore === null || !isEnabled()) return { recorded: 0, resetsDetected: 0 };
      try {
        const result = activeStore.recordSnapshots(snapshots, creditRedeemed);
        if (result.recorded > 0) maybePrune(now());
        return result;
      } catch (error) {
        onStorageError?.(error);
        return { recorded: 0, resetsDetected: 0 };
      }
    },
    recordClaudeLimits(accounts) {
      const activeStore = ensureStore();
      if (activeStore === null || !isEnabled()) return;
      const snapshots = claudeLimitsToSnapshots(accounts, now());
      if (snapshots.length === 0) return;
      try {
        const result = activeStore.recordSnapshots(snapshots);
        if (result.recorded > 0) maybePrune(now());
      } catch (error) {
        onStorageError?.(error);
      }
    },
    recordAntigravityLimits(accounts) {
      const activeStore = ensureStore();
      if (activeStore === null || !isEnabled()) return;
      const snapshots = antigravityLimitsToSnapshots(accounts, now());
      if (snapshots.length === 0) return;
      try {
        const result = activeStore.recordSnapshots(snapshots);
        if (result.recorded > 0) maybePrune(now());
      } catch (error) {
        onStorageError?.(error);
      }
    },
    recordCreditRedemption(marker) {
      const activeStore = ensureStore();
      if (activeStore === null || !isEnabled()) return;
      try {
        activeStore.recordCreditRedemption(marker);
      } catch (error) {
        onStorageError?.(error);
      }
    },
    observeResetCredits(accounts) {
      const activeStore = ensureStore();
      if (activeStore === null || !isEnabled() || accounts.length === 0) return 0;
      try {
        return activeStore.observeResetCreditBalances(accounts, now());
      } catch (error) {
        onStorageError?.(error);
        return 0;
      }
    },
    warmPassiveScan(days = 30) {
      return schedulePassiveCodexScan(days, { bypassFailureBackoff: true });
    },
    async getHistory(input = {}) {
      const initialStore = ensureStore();
      if (initialStore === null || !isEnabled()) return emptyHistory(now(), input);
      const days = input.days ?? 30;
      // Never block foreground history reads on Codex rollout scanning when SQLite already has
      // committed history; only await initial backfill on a genuinely empty database.
      const passivePromise = schedulePassiveCodexScan(days);
      if (!initialStore.hasAnySnapshots()) {
        await passivePromise;
        // If a wider pass was queued behind the initial scan, await it on an empty DB too.
        while (inFlightPassiveScan !== null) {
          await inFlightPassiveScan;
        }
      } else {
        void passivePromise;
      }
      if (!input.provider || input.provider === "codex") await recheckCodexOwner();
      if (store === null || !isEnabled()) return emptyHistory(now(), input);
      try {
        const currentMs = now();
        maybePrune(currentMs);
        const result = store.queryHistory({
          nowMs: currentMs,
          days,
          ...(input.bucketHours === undefined ? {} : { bucketHours: input.bucketHours }),
          ...(input.bucketMinutes === undefined ? {} : { bucketMinutes: input.bucketMinutes }),
          ...(input.provider === undefined ? {} : { provider: input.provider }),
        });
        return hasPendingPassiveScan() ? { ...result, passiveScanPending: true } : result;
      } catch (error) {
        onStorageError?.(error);
        return emptyHistory(now(), input);
      }
    },
    close() {
      closed = true;
      if (store === null) return;
      try {
        store.close();
      } catch {
        // Ignore close failures during shutdown.
      }
      store = null;
    },
  };
}
