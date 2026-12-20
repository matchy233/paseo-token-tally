import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import type { AntigravityLoginLimits } from "../../shared/contracts/antigravityLimits.js";
import type { ClaudeLoginLimits } from "../../shared/contracts/claudeLimits.js";
import type {
  QuotaHistoryInput,
  QuotaHistoryOutput,
  QuotaSnapshotInput,
} from "../../shared/contracts/quota.js";
import { paseoHome } from "../paseoHome.js";
import { scanCodexRolloutRateLimits } from "./codexRolloutQuota.js";
import {
  type CreditRedemptionMarker,
  defaultBucketHoursForDays,
  QuotaHistoryStore,
  type SqliteDatabaseSyncCtor,
} from "./historyStore.js";
import { antigravityLimitsToSnapshots, claudeLimitsToSnapshots } from "./normalize.js";

export { antigravityLimitsToSnapshots, claudeLimitsToSnapshots } from "./normalize.js";

const PASSIVE_SCAN_COOLDOWN_MS = 5 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

export interface QuotaHistoryServiceOptions {
  readonly dbPath?: string;
  readonly environment?: NodeJS.ProcessEnv;
  readonly home?: string;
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
  try {
    store = new QuotaHistoryStore(
      options.loadSqlite ? { path: dbPath, loadSqlite: options.loadSqlite } : dbPath,
    );
  } catch (error) {
    onStorageError?.(error);
    store = null;
  }

  let lastPassiveScanAt = 0;

  async function maybeScanPassiveCodex(days: number): Promise<void> {
    if (!isEnabled() || !isPassiveCodexScanEnabled() || store === null) return;
    const currentMs = now();
    if (currentMs - lastPassiveScanAt < PASSIVE_SCAN_COOLDOWN_MS) return;
    lastPassiveScanAt = currentMs;
    try {
      const sinceMs = currentMs - Math.max(30, days) * DAY_MS;
      const snapshots = await scanCodexRolloutRateLimits({ environment, home, sinceMs });
      if (snapshots.length > 0) store.recordSnapshots(snapshots);
    } catch {
      // Passive backfill is best-effort and must never fail history reads.
    }
  }

  return {
    get available() {
      return store !== null;
    },
    recordSnapshots(snapshots, creditRedeemed) {
      if (store === null || !isEnabled()) return { recorded: 0, resetsDetected: 0 };
      try {
        return store.recordSnapshots(snapshots, creditRedeemed);
      } catch (error) {
        onStorageError?.(error);
        return { recorded: 0, resetsDetected: 0 };
      }
    },
    recordClaudeLimits(accounts) {
      if (store === null || !isEnabled()) return;
      const snapshots = claudeLimitsToSnapshots(accounts, now());
      if (snapshots.length === 0) return;
      try {
        store.recordSnapshots(snapshots);
      } catch (error) {
        onStorageError?.(error);
      }
    },
    recordAntigravityLimits(accounts) {
      if (store === null || !isEnabled()) return;
      const snapshots = antigravityLimitsToSnapshots(accounts, now());
      if (snapshots.length === 0) return;
      try {
        store.recordSnapshots(snapshots);
      } catch (error) {
        onStorageError?.(error);
      }
    },
    recordCreditRedemption(marker) {
      if (store === null || !isEnabled()) return;
      try {
        store.recordCreditRedemption(marker);
      } catch (error) {
        onStorageError?.(error);
      }
    },
    async getHistory(input = {}) {
      if (store === null || !isEnabled()) return emptyHistory(now(), input);
      const days = input.days ?? 30;
      await maybeScanPassiveCodex(days);
      try {
        store.prune(now(), getRetentionDays?.());
        return store.queryHistory({
          nowMs: now(),
          days,
          ...(input.bucketHours === undefined ? {} : { bucketHours: input.bucketHours }),
          ...(input.bucketMinutes === undefined ? {} : { bucketMinutes: input.bucketMinutes }),
          ...(input.provider === undefined ? {} : { provider: input.provider }),
        });
      } catch (error) {
        onStorageError?.(error);
        return emptyHistory(now(), input);
      }
    },
    close() {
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
