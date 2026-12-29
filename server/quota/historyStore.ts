import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import type {
  DatabaseSync as NodeDatabaseSync,
  StatementSync as NodeStatementSync,
} from "node:sqlite";

import type {
  QuotaBarPoint,
  QuotaHistoryOutput,
  QuotaResetEvent,
  QuotaResetReason,
  QuotaSnapshotInput,
  QuotaWindowSeries,
} from "../../shared/contracts/quota.js";
import type { AccountResetCredits } from "../../shared/contracts/resetCredits.js";
import type { QuotaProvider } from "../../shared/contracts/quota.js";
import { CODEX_PASSIVE_ACCOUNT_KEY } from "./codexRolloutQuota.js";

const MINUTE_MS = 60 * 1000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;
const RESET_JITTER_MS = 60 * 1000;
const REBOUND_THRESHOLD_PCT = 15;
const SCHEDULED_REBOUND_MIN_PCT = 5;
const DEFAULT_RETENTION_DAYS = 180;

export type SqliteDatabaseSyncCtor = new (location: string) => NodeDatabaseSync;

/**
 * Loads `node:sqlite`'s `DatabaseSync` constructor lazily without a top-level static import,
 * so runtimes launched with `--no-experimental-sqlite` or without SQLite support can still
 * load the plugin server bundle and degrade fail-open.
 */
export function loadBuiltinSqliteDatabaseSync(): SqliteDatabaseSyncCtor | null {
  try {
    const getBuiltin = (process as { getBuiltinModule?: (id: string) => unknown }).getBuiltinModule;
    if (typeof getBuiltin !== "function") return null;
    const mod = getBuiltin("node:sqlite") as { DatabaseSync?: SqliteDatabaseSyncCtor } | undefined;
    return typeof mod?.DatabaseSync === "function" ? mod.DatabaseSync : null;
  } catch {
    return null;
  }
}

interface StoredSnapshot {
  readonly provider: QuotaProvider;
  readonly accountKey: string;
  readonly accountLabel: string | null;
  readonly planLabel: string | null;
  readonly windowId: string;
  readonly windowLabel: string;
  readonly durationSeconds: number | null;
  readonly capturedAtMs: number;
  readonly usedPct: number;
  readonly remainingPct: number;
  readonly resetsAtMs: number | null;
  readonly source: string;
}

export interface CreditRedemptionMarker {
  readonly provider: QuotaProvider;
  readonly accountKey: string;
  readonly atMs: number;
}

function clampPct(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(100, Math.round(value * 10) / 10));
}

function sanitizePositiveMs(value: number | null | undefined): number | null {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) return null;
  return Math.round(value);
}

function normalizeAccountKey(value: string): string {
  const trimmed = value.trim().toLowerCase();
  return trimmed.length > 0 ? trimmed : "default";
}

export function defaultBucketHoursForDays(days: number): number {
  if (days <= 1) return 1;
  if (days <= 7) return 4;
  return 12;
}

/**
 * Compares two consecutive chronological snapshots for the same `(provider, accountKey, windowId)`
 * and returns a reset event when the window rolled over or allowance jumped back up.
 */
export function detectQuotaResetTransition(
  prev: Pick<
    StoredSnapshot,
    "provider" | "accountKey" | "windowId" | "capturedAtMs" | "remainingPct" | "resetsAtMs"
  >,
  next: Pick<StoredSnapshot, "capturedAtMs" | "remainingPct" | "resetsAtMs">,
  creditRedemptions: readonly number[] = [],
): QuotaResetEvent | null {
  if (next.capturedAtMs <= prev.capturedAtMs) return null;

  const hasCredit = creditRedemptions.some(
    (atMs) => atMs >= prev.capturedAtMs - 5 * 60 * 1000 && atMs <= next.capturedAtMs + 5 * 60 * 1000,
  );
  const deltaRemaining = next.remainingPct - prev.remainingPct;
  const resetRolledForward =
    prev.resetsAtMs !== null &&
    next.resetsAtMs !== null &&
    next.resetsAtMs > prev.resetsAtMs + RESET_JITTER_MS;
  const scheduledResetElapsed =
    prev.resetsAtMs !== null && next.capturedAtMs >= prev.resetsAtMs - RESET_JITTER_MS;
  const crossedScheduledReset =
    prev.resetsAtMs !== null &&
    next.capturedAtMs >= prev.resetsAtMs &&
    prev.capturedAtMs < prev.resetsAtMs &&
    deltaRemaining >= SCHEDULED_REBOUND_MIN_PCT;

  let reason: QuotaResetReason | null = null;
  let detectedAtMs = next.capturedAtMs;

  if (hasCredit && (deltaRemaining >= SCHEDULED_REBOUND_MIN_PCT || resetRolledForward)) {
    reason = "credit_redeemed";
  } else if (resetRolledForward) {
    if (scheduledResetElapsed) {
      reason = "scheduled";
      if (
        prev.resetsAtMs !== null &&
        prev.resetsAtMs >= prev.capturedAtMs &&
        prev.resetsAtMs <= next.capturedAtMs
      ) {
        detectedAtMs = prev.resetsAtMs;
      }
    } else {
      reason = "rebound";
    }
  } else if (crossedScheduledReset) {
    reason = "scheduled";
    detectedAtMs = prev.resetsAtMs!;
  } else if (deltaRemaining >= REBOUND_THRESHOLD_PCT) {
    reason = "rebound";
  }

  if (reason === null) return null;
  return {
    provider: prev.provider,
    accountKey: prev.accountKey,
    windowId: prev.windowId,
    detectedAtMs,
    previousResetsAtMs: prev.resetsAtMs,
    newResetsAtMs: next.resetsAtMs,
    beforeRemainingPct: prev.remainingPct,
    afterRemainingPct: next.remainingPct,
    reason,
  };
}

interface CachedStatements {
  readonly hasAnySnapshot: NodeStatementSync;
  readonly insertCreditRedemption: NodeStatementSync;
  readonly upsertSnapshot: NodeStatementSync;
  readonly selectSnapshotsForKey: NodeStatementSync;
  readonly selectLatestSnapshotForKey: NodeStatementSync;
  readonly selectCreditsForKey: NodeStatementSync;
  readonly selectCreditsForProvider: NodeStatementSync;
  readonly hasCreditAtOrAfterForKey: NodeStatementSync;
  readonly hasCreditAtOrAfterForProvider: NodeStatementSync;
  readonly hasCreditInWindow: NodeStatementSync;
  readonly selectCreditBalance: NodeStatementSync;
  readonly upsertCreditBalance: NodeStatementSync;
  readonly selectRecentReboundForAccount: NodeStatementSync;
  readonly deleteResetsForKey: NodeStatementSync;
  readonly insertReset: NodeStatementSync;
  readonly pruneSnapshots: NodeStatementSync;
  readonly pruneResets: NodeStatementSync;
  readonly pruneCredits: NodeStatementSync;
  readonly selectWindowIdsForAccount: NodeStatementSync;
  readonly rangeSnapshotsAll: NodeStatementSync;
  readonly rangeSnapshotsProvider: NodeStatementSync;
  readonly latestSnapshotsAll: NodeStatementSync;
  readonly latestSnapshotsProvider: NodeStatementSync;
  readonly rangeResetsAll: NodeStatementSync;
  readonly rangeResetsProvider: NodeStatementSync;
  readonly latestResetsAll: NodeStatementSync;
  readonly latestResetsProvider: NodeStatementSync;
}

export class QuotaHistoryStore {
  private readonly db: NodeDatabaseSync;
  private readonly ownsDb: boolean;
  private readonly retentionDays: number;
  private readonly stmts: CachedStatements;
  private cachedHasSnapshots: boolean | null = null;
  private codexHomes: number | null = 1;
  private codexOwners?: NodeStatementSync;

  constructor(
    dbOrPath:
      | string
      | { readonly db: NodeDatabaseSync; readonly ownsDb?: boolean }
      | { readonly path: string; readonly loadSqlite?: () => SqliteDatabaseSyncCtor | null },
    retentionDays = DEFAULT_RETENTION_DAYS,
  ) {
    this.retentionDays = retentionDays;
    if (typeof dbOrPath === "string" || "path" in dbOrPath) {
      const path = typeof dbOrPath === "string" ? dbOrPath : dbOrPath.path;
      const loadSqlite =
        typeof dbOrPath === "string"
          ? loadBuiltinSqliteDatabaseSync
          : (dbOrPath.loadSqlite ?? loadBuiltinSqliteDatabaseSync);
      const DatabaseSync = loadSqlite();
      if (DatabaseSync === null) {
        throw new Error("node:sqlite is unavailable in this runtime");
      }
      if (path !== ":memory:") {
        NodeFS.mkdirSync(NodePath.dirname(path), { recursive: true });
      }
      this.db = new DatabaseSync(path);
      this.ownsDb = true;
    } else {
      this.db = dbOrPath.db;
      this.ownsDb = dbOrPath.ownsDb ?? false;
    }
    try {
      this.initSchema();
      this.stmts = this.prepareStatements();
    } catch (error) {
      if (this.ownsDb) {
        try {
          this.db.close();
        } catch {
          // Ignore close errors while unwinding initialization failure.
        }
      }
      throw error;
    }
  }

  private prepareStatements(): CachedStatements {
    return {
      hasAnySnapshot: this.db.prepare(`SELECT 1 FROM quota_snapshots LIMIT 1`),
      insertCreditRedemption: this.db.prepare(`
        INSERT OR IGNORE INTO quota_credit_redemptions (provider, account_key, at_ms)
        VALUES (?, ?, ?)
      `),
      upsertSnapshot: this.db.prepare(`
        INSERT INTO quota_snapshots (
          provider, account_key, window_id, captured_at_ms,
          account_label, plan_label, window_label, duration_seconds,
          used_pct, remaining_pct, resets_at_ms, source
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(provider, account_key, window_id, captured_at_ms) DO UPDATE SET
          account_label = COALESCE(excluded.account_label, quota_snapshots.account_label),
          plan_label = COALESCE(excluded.plan_label, quota_snapshots.plan_label),
          window_label = excluded.window_label,
          duration_seconds = COALESCE(excluded.duration_seconds, quota_snapshots.duration_seconds),
          used_pct = excluded.used_pct,
          remaining_pct = excluded.remaining_pct,
          resets_at_ms = excluded.resets_at_ms,
          source = excluded.source
        WHERE
          COALESCE(excluded.account_label, quota_snapshots.account_label) IS NOT quota_snapshots.account_label
          OR COALESCE(excluded.plan_label, quota_snapshots.plan_label) IS NOT quota_snapshots.plan_label
          OR excluded.window_label IS NOT quota_snapshots.window_label
          OR COALESCE(excluded.duration_seconds, quota_snapshots.duration_seconds) IS NOT quota_snapshots.duration_seconds
          OR excluded.used_pct IS NOT quota_snapshots.used_pct
          OR excluded.remaining_pct IS NOT quota_snapshots.remaining_pct
          OR excluded.resets_at_ms IS NOT quota_snapshots.resets_at_ms
          OR excluded.source IS NOT quota_snapshots.source
      `),
      selectSnapshotsForKey: this.db.prepare(`
        SELECT provider, account_key, account_label, plan_label, window_id, window_label,
               duration_seconds, captured_at_ms, used_pct, remaining_pct, resets_at_ms, source
        FROM quota_snapshots
        WHERE provider = ? AND account_key = ? AND window_id = ?
        ORDER BY captured_at_ms ASC
      `),
      selectLatestSnapshotForKey: this.db.prepare(`
        SELECT provider, account_key, window_id, captured_at_ms, remaining_pct, resets_at_ms
        FROM quota_snapshots
        WHERE provider = ? AND account_key = ? AND window_id = ?
        ORDER BY captured_at_ms DESC
        LIMIT 1
      `),
      selectCreditsForKey: this.db.prepare(`
        SELECT at_ms FROM quota_credit_redemptions
        WHERE provider = ? AND account_key = ?
        ORDER BY at_ms ASC
      `),
      selectCreditsForProvider: this.db.prepare(`
        SELECT at_ms FROM quota_credit_redemptions
        WHERE provider = ?
        ORDER BY at_ms ASC
      `),
      hasCreditAtOrAfterForKey: this.db.prepare(`
        SELECT 1 FROM quota_credit_redemptions
        WHERE provider = ? AND account_key = ? AND at_ms >= ?
        LIMIT 1
      `),
      hasCreditAtOrAfterForProvider: this.db.prepare(`
        SELECT 1 FROM quota_credit_redemptions
        WHERE provider = ? AND at_ms >= ?
        LIMIT 1
      `),
      hasCreditInWindow: this.db.prepare(`
        SELECT 1 FROM quota_credit_redemptions
        WHERE provider = ? AND account_key = ? AND at_ms >= ? AND at_ms <= ?
        LIMIT 1
      `),
      selectCreditBalance: this.db.prepare(`
        SELECT available_count, earliest_expires_at_ms, observed_at_ms
        FROM quota_credit_balances
        WHERE provider = ? AND account_key = ?
      `),
      upsertCreditBalance: this.db.prepare(`
        INSERT INTO quota_credit_balances (
          provider, account_key, available_count, earliest_expires_at_ms, observed_at_ms
        ) VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(provider, account_key) DO UPDATE SET
          available_count = excluded.available_count,
          earliest_expires_at_ms = excluded.earliest_expires_at_ms,
          observed_at_ms = excluded.observed_at_ms
      `),
      selectRecentReboundForAccount: this.db.prepare(`
        SELECT detected_at_ms FROM quota_resets
        WHERE provider = ? AND account_key = ? AND reason = 'rebound'
          AND detected_at_ms >= ? AND detected_at_ms <= ?
        ORDER BY detected_at_ms DESC
        LIMIT 1
      `),
      deleteResetsForKey: this.db.prepare(
        `DELETE FROM quota_resets WHERE provider = ? AND account_key = ? AND window_id = ?`,
      ),
      insertReset: this.db.prepare(`
        INSERT OR REPLACE INTO quota_resets (
          provider, account_key, window_id, detected_at_ms,
          previous_resets_at_ms, new_resets_at_ms,
          before_remaining_pct, after_remaining_pct, reason
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `),
      pruneSnapshots: this.db.prepare(`DELETE FROM quota_snapshots WHERE captured_at_ms < ?`),
      pruneResets: this.db.prepare(`DELETE FROM quota_resets WHERE detected_at_ms < ?`),
      pruneCredits: this.db.prepare(`DELETE FROM quota_credit_redemptions WHERE at_ms < ?`),
      selectWindowIdsForAccount: this.db.prepare(`
        SELECT DISTINCT window_id FROM quota_snapshots
        WHERE provider = ? AND account_key = ?
      `),
      rangeSnapshotsAll: this.db.prepare(`
        SELECT provider, account_key, window_id,
               captured_at_ms, remaining_pct
        FROM quota_snapshots
        WHERE captured_at_ms >= ? AND captured_at_ms <= ?
        ORDER BY provider ASC, account_key ASC, window_id ASC, captured_at_ms ASC
      `),
      rangeSnapshotsProvider: this.db.prepare(`
        SELECT provider, account_key, window_id,
               captured_at_ms, remaining_pct
        FROM quota_snapshots
        WHERE provider = ? AND captured_at_ms >= ? AND captured_at_ms <= ?
        ORDER BY provider ASC, account_key ASC, window_id ASC, captured_at_ms ASC
      `),
      latestSnapshotsAll: this.db.prepare(`
        SELECT provider, account_key, window_id,
               account_label, plan_label, window_label, duration_seconds,
               captured_at_ms, remaining_pct, resets_at_ms
        FROM (
          SELECT provider, account_key, window_id,
                 account_label, plan_label, window_label, duration_seconds,
                 captured_at_ms, remaining_pct, resets_at_ms,
                 ROW_NUMBER() OVER (
                   PARTITION BY provider, account_key, window_id
                   ORDER BY captured_at_ms DESC
                 ) AS rn
          FROM quota_snapshots
        )
        WHERE rn = 1
      `),
      latestSnapshotsProvider: this.db.prepare(`
        SELECT provider, account_key, window_id,
               account_label, plan_label, window_label, duration_seconds,
               captured_at_ms, remaining_pct, resets_at_ms
        FROM (
          SELECT provider, account_key, window_id,
                 account_label, plan_label, window_label, duration_seconds,
                 captured_at_ms, remaining_pct, resets_at_ms,
                 ROW_NUMBER() OVER (
                   PARTITION BY provider, account_key, window_id
                   ORDER BY captured_at_ms DESC
                 ) AS rn
          FROM quota_snapshots
          WHERE provider = ?
        )
        WHERE rn = 1
      `),
      rangeResetsAll: this.db.prepare(`
        SELECT provider, account_key, window_id, detected_at_ms,
               previous_resets_at_ms, new_resets_at_ms,
               before_remaining_pct, after_remaining_pct, reason
        FROM quota_resets
        WHERE detected_at_ms >= ? AND detected_at_ms <= ?
        ORDER BY provider ASC, account_key ASC, window_id ASC, detected_at_ms ASC
      `),
      rangeResetsProvider: this.db.prepare(`
        SELECT provider, account_key, window_id, detected_at_ms,
               previous_resets_at_ms, new_resets_at_ms,
               before_remaining_pct, after_remaining_pct, reason
        FROM quota_resets
        WHERE provider = ? AND detected_at_ms >= ? AND detected_at_ms <= ?
        ORDER BY provider ASC, account_key ASC, window_id ASC, detected_at_ms ASC
      `),
      latestResetsAll: this.db.prepare(`
        SELECT provider, account_key, window_id, detected_at_ms, reason
        FROM (
          SELECT provider, account_key, window_id, detected_at_ms, reason,
                 ROW_NUMBER() OVER (
                   PARTITION BY provider, account_key, window_id
                   ORDER BY detected_at_ms DESC
                 ) AS rn
          FROM quota_resets
        )
        WHERE rn = 1
      `),
      latestResetsProvider: this.db.prepare(`
        SELECT provider, account_key, window_id, detected_at_ms, reason
        FROM (
          SELECT provider, account_key, window_id, detected_at_ms, reason,
                 ROW_NUMBER() OVER (
                   PARTITION BY provider, account_key, window_id
                   ORDER BY detected_at_ms DESC
                 ) AS rn
          FROM quota_resets
          WHERE provider = ?
        )
        WHERE rn = 1
      `),
    };
  }

  hasAnySnapshots(): boolean {
    if (this.cachedHasSnapshots === true) return true;
    const found = this.stmts.hasAnySnapshot.get() !== undefined;
    if (found) this.cachedHasSnapshots = true;
    return found;
  }

  private initSchema(): void {
    this.db.exec(`
      PRAGMA busy_timeout = 5000;
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = NORMAL;
      CREATE TABLE IF NOT EXISTS quota_snapshots (
        provider TEXT NOT NULL,
        account_key TEXT NOT NULL,
        window_id TEXT NOT NULL,
        captured_at_ms INTEGER NOT NULL,
        account_label TEXT,
        plan_label TEXT,
        window_label TEXT NOT NULL,
        duration_seconds INTEGER,
        used_pct REAL NOT NULL,
        remaining_pct REAL NOT NULL,
        resets_at_ms INTEGER,
        source TEXT NOT NULL,
        PRIMARY KEY (provider, account_key, window_id, captured_at_ms)
      );
      CREATE INDEX IF NOT EXISTS idx_quota_snapshots_lookup
        ON quota_snapshots (provider, account_key, window_id, captured_at_ms);
      CREATE INDEX IF NOT EXISTS idx_quota_snapshots_time
        ON quota_snapshots (captured_at_ms);

      CREATE TABLE IF NOT EXISTS quota_resets (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        provider TEXT NOT NULL,
        account_key TEXT NOT NULL,
        window_id TEXT NOT NULL,
        detected_at_ms INTEGER NOT NULL,
        previous_resets_at_ms INTEGER,
        new_resets_at_ms INTEGER,
        before_remaining_pct REAL NOT NULL,
        after_remaining_pct REAL NOT NULL,
        reason TEXT NOT NULL,
        UNIQUE(provider, account_key, window_id, detected_at_ms)
      );
      CREATE INDEX IF NOT EXISTS idx_quota_resets_lookup
        ON quota_resets (provider, account_key, window_id, detected_at_ms);
      CREATE INDEX IF NOT EXISTS idx_quota_resets_detected
        ON quota_resets (detected_at_ms);

      CREATE TABLE IF NOT EXISTS quota_credit_redemptions (
        provider TEXT NOT NULL,
        account_key TEXT NOT NULL,
        at_ms INTEGER NOT NULL,
        PRIMARY KEY (provider, account_key, at_ms)
      );
      CREATE INDEX IF NOT EXISTS idx_quota_credit_redemptions_at
        ON quota_credit_redemptions (at_ms);

      CREATE TABLE IF NOT EXISTS quota_credit_balances (
        provider TEXT NOT NULL,
        account_key TEXT NOT NULL,
        available_count INTEGER NOT NULL,
        earliest_expires_at_ms INTEGER,
        observed_at_ms INTEGER NOT NULL,
        PRIMARY KEY (provider, account_key)
      );
    `);

    this.migrateClaudeWeeklyWindowIds();
    this.migrateEarlyScheduledResets();
  }

  /**
   * Idempotently reclassifies legacy resets that rolled `resets_at` forward well before
   * `previous_resets_at_ms` elapsed and were previously stored as `scheduled`.
   */
  private migrateEarlyScheduledResets(): void {
    const affected = this.db
      .prepare(
        `SELECT DISTINCT provider, account_key, window_id
         FROM quota_resets
         WHERE reason = 'scheduled'
           AND previous_resets_at_ms IS NOT NULL
           AND detected_at_ms < previous_resets_at_ms - ?`,
      )
      .all(RESET_JITTER_MS) as unknown as Array<{
      provider: QuotaProvider;
      account_key: string;
      window_id: string;
    }>;

    if (affected.length === 0) return;

    this.db.exec("BEGIN");
    try {
      for (const row of affected) {
        this.recomputeResetsForKeyDirect(
          row.provider,
          String(row.account_key),
          String(row.window_id),
        );
      }
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  /**
   * Idempotently merges pre-upgrade Claude `weekly` rows into `seven_day` so each account
   * keeps a single Weekly series across upgrades. Collision-safe on exact timestamps.
   */
  private migrateClaudeWeeklyWindowIds(): void {
    const affectedRows = this.db
      .prepare(
        `SELECT DISTINCT account_key FROM quota_snapshots
         WHERE provider = 'claude' AND window_id = 'weekly'
         UNION
         SELECT DISTINCT account_key FROM quota_resets
         WHERE provider = 'claude' AND window_id = 'weekly'`,
      )
      .all() as unknown as Array<{ account_key: string }>;

    if (affectedRows.length === 0) return;

    this.db.exec("BEGIN");
    try {
      const preservedResets = this.db
        .prepare(
          `SELECT account_key, detected_at_ms, previous_resets_at_ms, new_resets_at_ms,
                  before_remaining_pct, after_remaining_pct, reason
           FROM quota_resets
           WHERE provider = 'claude' AND window_id IN ('weekly', 'seven_day')
             AND reason = 'credit_redeemed'
           ORDER BY CASE WHEN window_id = 'seven_day' THEN 1 ELSE 0 END ASC`,
        )
        .all() as unknown as Array<{
        account_key: string;
        detected_at_ms: number;
        previous_resets_at_ms: number | null;
        new_resets_at_ms: number | null;
        before_remaining_pct: number;
        after_remaining_pct: number;
        reason: QuotaResetReason;
      }>;

      this.db.exec(`
        INSERT OR IGNORE INTO quota_snapshots (
          provider, account_key, window_id, captured_at_ms,
          account_label, plan_label, window_label, duration_seconds,
          used_pct, remaining_pct, resets_at_ms, source
        )
        SELECT
          provider, account_key, 'seven_day', captured_at_ms,
          account_label, plan_label, window_label, duration_seconds,
          used_pct, remaining_pct, resets_at_ms, source
        FROM quota_snapshots
        WHERE provider = 'claude' AND window_id = 'weekly';

        DELETE FROM quota_snapshots
        WHERE provider = 'claude' AND window_id = 'weekly';

        INSERT OR IGNORE INTO quota_resets (
          provider, account_key, window_id, detected_at_ms,
          previous_resets_at_ms, new_resets_at_ms,
          before_remaining_pct, after_remaining_pct, reason
        )
        SELECT
          provider, account_key, 'seven_day', detected_at_ms,
          previous_resets_at_ms, new_resets_at_ms,
          before_remaining_pct, after_remaining_pct, reason
        FROM quota_resets
        WHERE provider = 'claude' AND window_id = 'weekly';

        DELETE FROM quota_resets
        WHERE provider = 'claude' AND window_id = 'weekly';
      `);

      const affectedKeys = new Set(affectedRows.map((row) => String(row.account_key)));
      if (preservedResets.length > 0) {
        const seedCreditRedemption = this.db.prepare(`
          INSERT OR IGNORE INTO quota_credit_redemptions (provider, account_key, at_ms)
          VALUES ('claude', ?, ?)
        `);
        for (const reset of preservedResets) {
          const accountKey = String(reset.account_key);
          if (!affectedKeys.has(accountKey)) continue;
          seedCreditRedemption.run(accountKey, Number(reset.detected_at_ms));
        }
      }

      for (const row of affectedRows) {
        this.recomputeResetsForKeyDirect("claude", String(row.account_key), "seven_day");
      }

      if (preservedResets.length > 0) {
        const restoreCreditReset = this.db.prepare(`
          INSERT OR REPLACE INTO quota_resets (
            provider, account_key, window_id, detected_at_ms,
            previous_resets_at_ms, new_resets_at_ms,
            before_remaining_pct, after_remaining_pct, reason
          ) VALUES ('claude', ?, 'seven_day', ?, ?, ?, ?, ?, ?)
        `);
        for (const reset of preservedResets) {
          const accountKey = String(reset.account_key);
          if (!affectedKeys.has(accountKey)) continue;
          restoreCreditReset.run(
            accountKey,
            Number(reset.detected_at_ms),
            reset.previous_resets_at_ms == null ? null : Number(reset.previous_resets_at_ms),
            reset.new_resets_at_ms == null ? null : Number(reset.new_resets_at_ms),
            Number(reset.before_remaining_pct),
            Number(reset.after_remaining_pct),
            reset.reason,
          );
        }
      }

      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  close(): void {
    if (this.ownsDb) this.db.close();
  }

  observeCodexHomes(count: number | null): void {
    this.codexHomes = count;
  }

  get hasSingleCodexHome(): boolean {
    return this.codexHomes === 1;
  }

  // Rollouts carry no email. Even one visible card can belong to a different home.
  private codexAccountCount(): number | null {
    if (this.codexHomes === null) return null;
    this.codexOwners ??= this.db.prepare(`
      WITH owners AS (
        SELECT account_key FROM quota_snapshots WHERE provider = 'codex' GROUP BY account_key
        UNION SELECT account_key FROM quota_credit_redemptions WHERE provider = 'codex'
        UNION SELECT account_key FROM quota_credit_balances WHERE provider = 'codex'
      )
      SELECT COUNT(*) FILTER (WHERE instr(account_key, '@') > 0) AS emails,
             COUNT(*) FILTER (WHERE account_key GLOB 'codex-passive:*') AS extra_homes
      FROM owners
    `);
    const row = this.codexOwners.get()!;
    return Math.max(this.codexHomes, Number(row["emails"]), 1 + Number(row["extra_homes"]));
  }

  private canUseCodexCredits(provider: QuotaProvider, key: string): boolean {
    return provider === "codex" && key === CODEX_PASSIVE_ACCOUNT_KEY && this.codexAccountCount() === 1;
  }

  recordCreditRedemption(marker: CreditRedemptionMarker): void {
    this.db.exec("BEGIN");
    try {
      const affected = this.insertRedemptionAndCollectWindows(marker);
      for (const key of affected) {
        this.recomputeResetsForKey(key.provider, key.accountKey, key.windowId);
      }
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  private insertRedemptionAndCollectWindows(
    marker: CreditRedemptionMarker,
  ): Array<{ provider: QuotaProvider; accountKey: string; windowId: string }> {
    const accountKey = normalizeAccountKey(marker.accountKey);
    const result = this.stmts.insertCreditRedemption.run(
      marker.provider,
      accountKey,
      Math.round(marker.atMs),
    );
    if (Number(result.changes) <= 0) return [];
    const collected = this.listWindowsForAccount(marker.provider, accountKey);
    if (
      marker.provider === "codex" &&
      accountKey !== CODEX_PASSIVE_ACCOUNT_KEY &&
      this.codexAccountCount() === 1
    ) {
      collected.push(...this.listWindowsForAccount("codex", CODEX_PASSIVE_ACCOUNT_KEY));
    }
    return collected;
  }

  private listWindowsForAccount(
    provider: QuotaProvider,
    accountKey: string,
  ): Array<{ provider: QuotaProvider; accountKey: string; windowId: string }> {
    const windows = this.stmts.selectWindowIdsForAccount.all(
      provider,
      accountKey,
    ) as unknown as Array<{ window_id: string }>;
    return windows.map((row) => ({ provider, accountKey, windowId: String(row.window_id) }));
  }

  /**
   * Tracks per-account banked reset credit balances and infers external redemptions when an
   * unexpired credit count drops between observations.
   */
  observeResetCreditBalances(
    accounts: readonly AccountResetCredits[],
    observedAtMs: number,
  ): number {
    const nowMs = sanitizePositiveMs(observedAtMs);
    if (nowMs === null || accounts.length === 0) return 0;

    let inferred = 0;
    this.db.exec("BEGIN");
    try {
      for (const account of accounts) {
        const accountKey = normalizeAccountKey(account.email ?? `${account.provider}-local`);
        const expiries = account.options
          .map((opt) => (opt.expiresAt ? Date.parse(opt.expiresAt) : Number.NaN))
          .filter((ms) => Number.isFinite(ms) && ms > 0);
        const earliestExpiresAtMs = expiries.length > 0 ? Math.round(Math.min(...expiries)) : null;

        const prev = this.stmts.selectCreditBalance.get(
          account.provider,
          accountKey,
        ) as
          | {
              available_count: number;
              earliest_expires_at_ms: number | null;
              observed_at_ms: number;
            }
          | undefined;

        if (prev && nowMs < Number(prev.observed_at_ms)) continue;

        if (prev && account.availableCount < Number(prev.available_count)) {
          const prevExpires =
            prev.earliest_expires_at_ms == null ? null : Number(prev.earliest_expires_at_ms);
          const couldBeExpiration = prevExpires !== null && prevExpires <= nowMs;
          if (!couldBeExpiration) {
            const windowStart = Number(prev.observed_at_ms) - 5 * MINUTE_MS;
            const windowEnd = nowMs + 5 * MINUTE_MS;
            const alreadyRecorded =
              this.stmts.hasCreditInWindow.get(
                account.provider,
                accountKey,
                windowStart,
                windowEnd,
              ) !== undefined;
            if (!alreadyRecorded) {
              const matched = (
                this.stmts.selectRecentReboundForAccount.get(
                  account.provider,
                  accountKey,
                  windowStart,
                  windowEnd,
                ) ??
                (account.provider === "codex" && this.codexAccountCount() === 1
                  ? this.stmts.selectRecentReboundForAccount.get(
                      "codex",
                      CODEX_PASSIVE_ACCOUNT_KEY,
                      windowStart,
                      windowEnd,
                    )
                  : undefined)
              ) as { detected_at_ms: number } | undefined;
              const atMs = matched ? Number(matched.detected_at_ms) : nowMs;
              const affected = this.insertRedemptionAndCollectWindows({
                provider: account.provider,
                accountKey,
                atMs,
              });
              for (const key of affected) {
                this.recomputeResetsForKey(key.provider, key.accountKey, key.windowId);
              }
              inferred += 1;
            }
          }
        }

        this.stmts.upsertCreditBalance.run(
          account.provider,
          accountKey,
          account.availableCount,
          earliestExpiresAtMs,
          nowMs,
        );
      }
      this.db.exec("COMMIT");
      return inferred;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  /**
   * Inserts quota snapshots at their exact capture timestamps (idempotent per exact timestamp so
   * out-of-order replays and same-minute resets produce identical history) and recomputes reset
   * transitions only for series whose stored rows actually changed.
   */
  recordSnapshots(
    snapshots: readonly QuotaSnapshotInput[],
    creditRedeemed?: CreditRedemptionMarker,
  ): { recorded: number; resetsDetected: number } {
    if (!creditRedeemed && snapshots.length === 0) return { recorded: 0, resetsDetected: 0 };

    type TransitionPoint = Pick<
      StoredSnapshot,
      "provider" | "accountKey" | "windowId" | "capturedAtMs" | "remainingPct" | "resetsAtMs"
    >;
    interface AffectedSeries {
      readonly provider: QuotaProvider;
      readonly accountKey: string;
      readonly windowId: string;
      needsFullRebuild: boolean;
      readonly priorLatest: TransitionPoint | null;
      readonly appended: TransitionPoint[];
      readonly seenTimestamps: Set<number>;
    }

    const affectedKeys = new Map<string, AffectedSeries>();
    const priorLatestByKey = new Map<string, TransitionPoint | null>();
    let recorded = 0;

    this.db.exec("BEGIN");
    try {
      if (creditRedeemed) {
        for (const key of this.insertRedemptionAndCollectWindows(creditRedeemed)) {
          affectedKeys.set(`${key.provider}\0${key.accountKey}\0${key.windowId}`, {
            ...key,
            needsFullRebuild: true,
            priorLatest: null,
            appended: [],
            seenTimestamps: new Set(),
          });
        }
      }
      for (const raw of snapshots) {
        const capturedAtMs = sanitizePositiveMs(raw.capturedAtMs);
        if (capturedAtMs === null) continue;
        const accountKey = normalizeAccountKey(raw.accountKey);
        const usedPct = clampPct(raw.usedPct);
        const remainingPct = clampPct(raw.remainingPct);
        const resetsAtMs = sanitizePositiveMs(raw.resetsAtMs);
        const mapKey = `${raw.provider}\0${accountKey}\0${raw.windowId}`;

        if (!priorLatestByKey.has(mapKey) && !affectedKeys.get(mapKey)?.needsFullRebuild) {
          priorLatestByKey.set(
            mapKey,
            this.readLatestTransitionPoint(raw.provider, accountKey, raw.windowId),
          );
        }

        const result = this.stmts.upsertSnapshot.run(
          raw.provider,
          accountKey,
          raw.windowId,
          capturedAtMs,
          raw.accountLabel ?? null,
          raw.planLabel ?? null,
          raw.windowLabel,
          raw.durationSeconds != null && raw.durationSeconds > 0
            ? Math.round(raw.durationSeconds)
            : null,
          usedPct,
          remainingPct,
          resetsAtMs,
          raw.source,
        );
        if (Number(result.changes) > 0) {
          recorded += 1;
          let series = affectedKeys.get(mapKey);
          if (!series) {
            series = {
              provider: raw.provider,
              accountKey,
              windowId: raw.windowId,
              needsFullRebuild: false,
              priorLatest: priorLatestByKey.get(mapKey) ?? null,
              appended: [],
              seenTimestamps: new Set(),
            };
            affectedKeys.set(mapKey, series);
          }
          if (!series.needsFullRebuild) {
            if (
              (series.priorLatest !== null && capturedAtMs <= series.priorLatest.capturedAtMs) ||
              series.seenTimestamps.has(capturedAtMs)
            ) {
              series.needsFullRebuild = true;
            } else {
              series.seenTimestamps.add(capturedAtMs);
              series.appended.push({
                provider: raw.provider,
                accountKey,
                windowId: raw.windowId,
                capturedAtMs,
                remainingPct,
                resetsAtMs,
              });
            }
          }
        }
      }

      let resetsDetected = 0;
      for (const series of affectedKeys.values()) {
        resetsDetected += series.needsFullRebuild
          ? this.recomputeResetsForKey(series.provider, series.accountKey, series.windowId)
          : this.appendResetsForKey(series.provider, series.accountKey, series.windowId, series.priorLatest, series.appended);
      }
      this.db.exec("COMMIT");
      if (recorded > 0) this.cachedHasSnapshots = true;
      return { recorded, resetsDetected };
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  private readLatestTransitionPoint(
    provider: QuotaProvider,
    accountKey: string,
    windowId: string,
  ): Pick<
    StoredSnapshot,
    "provider" | "accountKey" | "windowId" | "capturedAtMs" | "remainingPct" | "resetsAtMs"
  > | null {
    const row = this.stmts.selectLatestSnapshotForKey.get(provider, accountKey, windowId) as
      | Record<string, unknown>
      | undefined;
    if (!row) return null;
    return {
      provider: row["provider"] as QuotaProvider,
      accountKey: String(row["account_key"]),
      windowId: String(row["window_id"]),
      capturedAtMs: Number(row["captured_at_ms"]),
      remainingPct: Number(row["remaining_pct"]),
      resetsAtMs: sanitizePositiveMs(
        row["resets_at_ms"] == null ? null : Number(row["resets_at_ms"]),
      ),
    };
  }

  private appendResetsForKey(
    provider: QuotaProvider,
    accountKey: string,
    windowId: string,
    priorLatest: Pick<
      StoredSnapshot,
      "provider" | "accountKey" | "windowId" | "capturedAtMs" | "remainingPct" | "resetsAtMs"
    > | null,
    appended: Array<
      Pick<
        StoredSnapshot,
        "provider" | "accountKey" | "windowId" | "capturedAtMs" | "remainingPct" | "resetsAtMs"
      >
    >,
  ): number {
    if (appended.length === 0) return 0;
    appended.sort((a, b) => a.capturedAtMs - b.capturedAtMs);
    const earliestPrevMs = priorLatest ? priorLatest.capturedAtMs : appended[0]!.capturedAtMs;
    const creditCutoffMs = earliestPrevMs - 5 * MINUTE_MS;
    const hasNearbyCredit =
      this.canUseCodexCredits(provider, accountKey)
        ? this.stmts.hasCreditAtOrAfterForProvider.get("codex", creditCutoffMs) !== undefined
        : this.stmts.hasCreditAtOrAfterForKey.get(provider, accountKey, creditCutoffMs) !==
          undefined;
    if (hasNearbyCredit) {
      return this.recomputeResetsForKey(provider, accountKey, windowId);
    }

    let count = 0;
    let prev = priorLatest;
    for (const next of appended) {
      if (prev !== null) {
        const event = detectQuotaResetTransition(prev, next, []);
        if (event !== null) {
          this.stmts.insertReset.run(
            event.provider,
            event.accountKey,
            event.windowId,
            event.detectedAtMs,
            event.previousResetsAtMs,
            event.newResetsAtMs,
            event.beforeRemainingPct,
            event.afterRemainingPct,
            event.reason,
          );
          count += 1;
        }
      }
      prev = next;
    }
    return count;
  }

  /** Used inside `initSchema` before prepared statements are initialized. */
  private recomputeResetsForKeyDirect(
    provider: QuotaProvider,
    accountKey: string,
    windowId: string,
  ): number {
    const rows = this.db
      .prepare(
        `SELECT provider, account_key, account_label, plan_label, window_id, window_label,
                duration_seconds, captured_at_ms, used_pct, remaining_pct, resets_at_ms, source
         FROM quota_snapshots
         WHERE provider = ? AND account_key = ? AND window_id = ?
         ORDER BY captured_at_ms ASC`,
      )
      .all(provider, accountKey, windowId) as unknown as Array<Record<string, unknown>>;

    const creditRows = (
      this.canUseCodexCredits(provider, accountKey)
        ? this.db
            .prepare(
              `SELECT at_ms FROM quota_credit_redemptions
               WHERE provider = 'codex'
               ORDER BY at_ms ASC`,
            )
            .all()
        : this.db
            .prepare(
              `SELECT at_ms FROM quota_credit_redemptions
               WHERE provider = ? AND account_key = ?
               ORDER BY at_ms ASC`,
            )
            .all(provider, accountKey)
    ) as unknown as Array<{ at_ms: number }>;

    return this.rebuildResetsFromRows(
      provider,
      accountKey,
      windowId,
      rows,
      creditRows,
      this.db.prepare(
        `DELETE FROM quota_resets WHERE provider = ? AND account_key = ? AND window_id = ?`,
      ),
      this.db.prepare(`
        INSERT OR REPLACE INTO quota_resets (
          provider, account_key, window_id, detected_at_ms,
          previous_resets_at_ms, new_resets_at_ms,
          before_remaining_pct, after_remaining_pct, reason
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `),
    );
  }

  private recomputeResetsForKey(
    provider: QuotaProvider,
    accountKey: string,
    windowId: string,
  ): number {
    const rows = this.stmts.selectSnapshotsForKey.all(
      provider,
      accountKey,
      windowId,
    ) as unknown as Array<Record<string, unknown>>;
    const creditRows = (
      this.canUseCodexCredits(provider, accountKey)
        ? this.stmts.selectCreditsForProvider.all("codex")
        : this.stmts.selectCreditsForKey.all(provider, accountKey)
    ) as unknown as Array<{ at_ms: number }>;
    return this.rebuildResetsFromRows(
      provider,
      accountKey,
      windowId,
      rows,
      creditRows,
      this.stmts.deleteResetsForKey,
      this.stmts.insertReset,
    );
  }

  private rebuildResetsFromRows(
    provider: QuotaProvider,
    accountKey: string,
    windowId: string,
    rows: readonly Record<string, unknown>[],
    creditRows: readonly { at_ms: number }[],
    deleteStmt: NodeStatementSync,
    insertStmt: NodeStatementSync,
  ): number {
    const credits = creditRows.map((row) => Number(row.at_ms));
    const snapshots: StoredSnapshot[] = rows.map((row) => ({
      provider: row["provider"] as QuotaProvider,
      accountKey: String(row["account_key"]),
      accountLabel: row["account_label"] == null ? null : String(row["account_label"]),
      planLabel: row["plan_label"] == null ? null : String(row["plan_label"]),
      windowId: String(row["window_id"]),
      windowLabel: String(row["window_label"]),
      durationSeconds: row["duration_seconds"] == null ? null : Number(row["duration_seconds"]),
      capturedAtMs: Number(row["captured_at_ms"]),
      usedPct: Number(row["used_pct"]),
      remainingPct: Number(row["remaining_pct"]),
      resetsAtMs: sanitizePositiveMs(
        row["resets_at_ms"] == null ? null : Number(row["resets_at_ms"]),
      ),
      source: String(row["source"]),
    }));

    deleteStmt.run(provider, accountKey, windowId);

    if (snapshots.length < 2) return 0;

    let count = 0;
    const availableCredits = [...credits];
    for (let i = 1; i < snapshots.length; i += 1) {
      const prev = snapshots[i - 1]!;
      const next = snapshots[i]!;
      const event = detectQuotaResetTransition(prev, next, availableCredits);
      if (event === null) continue;
      if (event.reason === "credit_redeemed") {
        // One credit redemption can only explain a single reset transition; consuming it prevents
        // an anchored marker at `prev.capturedAtMs` from bleeding into the following transition.
        const matchedIdx = availableCredits.findIndex(
          (atMs) =>
            atMs >= prev.capturedAtMs - 5 * MINUTE_MS &&
            atMs <= next.capturedAtMs + 5 * MINUTE_MS,
        );
        if (matchedIdx >= 0) availableCredits.splice(matchedIdx, 1);
      }
      insertStmt.run(
        event.provider,
        event.accountKey,
        event.windowId,
        event.detectedAtMs,
        event.previousResetsAtMs,
        event.newResetsAtMs,
        event.beforeRemainingPct,
        event.afterRemainingPct,
        event.reason,
      );
      count += 1;
    }
    return count;
  }

  prune(nowMs: number, retentionDays?: number | null): void {
    const effective = retentionDays === undefined ? this.retentionDays : retentionDays;
    if (effective === null) return;
    const cutoffMs = nowMs - Math.max(1, effective) * DAY_MS;
    const deleted = this.stmts.pruneSnapshots.run(cutoffMs);
    this.stmts.pruneResets.run(cutoffMs);
    this.stmts.pruneCredits.run(cutoffMs);
    if (Number(deleted.changes) > 0) this.cachedHasSnapshots = null;
  }

  /**
   * Queries aligned drawdown bar series and reset markers for the "Recent plan usage" chart
   * using 4 batched prepared statements instead of N+1 per-series lookups.
   */
  queryHistory(options: {
    readonly nowMs: number;
    readonly days?: number;
    readonly bucketHours?: number;
    readonly bucketMinutes?: number;
    readonly provider?: QuotaProvider;
  }): QuotaHistoryOutput {
    const days = Math.max(1, Math.min(90, Math.round(options.days ?? 30)));
    const rawBucketHours = options.bucketHours ?? defaultBucketHoursForDays(days);
    const bucketMinutes =
      options.bucketMinutes !== undefined
        ? Math.max(5, Math.min(1440, Math.round(options.bucketMinutes)))
        : rawBucketHours * 60;
    const bucketHours = Math.max(1, Math.round(bucketMinutes / 60));
    const bucketMs = bucketMinutes * MINUTE_MS;
    const endMs = Math.ceil(options.nowMs / bucketMs) * bucketMs;
    const bucketCount = Math.max(1, Math.ceil((days * DAY_MS) / bucketMs));
    const startMs = endMs - bucketCount * bucketMs;

    const rangeRows = (
      options.provider
        ? this.stmts.rangeSnapshotsProvider.all(options.provider, startMs, endMs)
        : this.stmts.rangeSnapshotsAll.all(startMs, endMs)
    ) as unknown as Array<{
      provider: QuotaProvider;
      account_key: string;
      window_id: string;
      captured_at_ms: number;
      remaining_pct: number;
    }>;

    if (rangeRows.length === 0) {
      return {
        generatedAt: new Date(options.nowMs).toISOString(),
        days,
        bucketHours,
        bucketMinutes,
        series: [],
      };
    }

    const snapshotsByKey = new Map<
      string,
      {
        provider: QuotaProvider;
        accountKey: string;
        windowId: string;
        rows: Array<{ capturedAtMs: number; remainingPct: number }>;
      }
    >();
    for (const row of rangeRows) {
      const provider = row.provider;
      const accountKey = String(row.account_key);
      const windowId = String(row.window_id);
      const key = `${provider}\0${accountKey}\0${windowId}`;
      let group = snapshotsByKey.get(key);
      if (!group) {
        group = { provider, accountKey, windowId, rows: [] };
        snapshotsByKey.set(key, group);
      }
      group.rows.push({
        capturedAtMs: Number(row.captured_at_ms),
        remainingPct: Number(row.remaining_pct),
      });
    }

    const latestRows = (
      options.provider
        ? this.stmts.latestSnapshotsProvider.all(options.provider)
        : this.stmts.latestSnapshotsAll.all()
    ) as unknown as Array<Record<string, unknown>>;
    const latestByKey = new Map<string, Record<string, unknown>>();
    for (const row of latestRows) {
      const key = `${String(row["provider"])}\0${String(row["account_key"])}\0${String(row["window_id"])}`;
      latestByKey.set(key, row);
    }

    const rangeResetRows = (
      options.provider
        ? this.stmts.rangeResetsProvider.all(options.provider, startMs, endMs)
        : this.stmts.rangeResetsAll.all(startMs, endMs)
    ) as unknown as Array<Record<string, unknown>>;
    const resetsByKey = new Map<string, QuotaResetEvent[]>();
    for (const row of rangeResetRows) {
      const provider = row["provider"] as QuotaProvider;
      const accountKey = String(row["account_key"]);
      const windowId = String(row["window_id"]);
      const key = `${provider}\0${accountKey}\0${windowId}`;
      let list = resetsByKey.get(key);
      if (!list) {
        list = [];
        resetsByKey.set(key, list);
      }
      list.push({
        provider,
        accountKey,
        windowId,
        detectedAtMs: Number(row["detected_at_ms"]),
        previousResetsAtMs: sanitizePositiveMs(
          row["previous_resets_at_ms"] == null ? null : Number(row["previous_resets_at_ms"]),
        ),
        newResetsAtMs: sanitizePositiveMs(
          row["new_resets_at_ms"] == null ? null : Number(row["new_resets_at_ms"]),
        ),
        beforeRemainingPct: Number(row["before_remaining_pct"]),
        afterRemainingPct: Number(row["after_remaining_pct"]),
        reason: row["reason"] as QuotaResetReason,
      });
    }

    const latestResetRows = (
      options.provider
        ? this.stmts.latestResetsProvider.all(options.provider)
        : this.stmts.latestResetsAll.all()
    ) as unknown as Array<{
      provider: string;
      account_key: string;
      window_id: string;
      detected_at_ms: number;
      reason: QuotaResetReason;
    }>;
    const latestResetByKey = new Map<string, { detected_at_ms: number; reason: QuotaResetReason }>();
    for (const row of latestResetRows) {
      const key = `${String(row.provider)}\0${String(row.account_key)}\0${String(row.window_id)}`;
      latestResetByKey.set(key, {
        detected_at_ms: Number(row.detected_at_ms),
        reason: row.reason,
      });
    }

    const series: QuotaWindowSeries[] = [];
    for (const [key, group] of snapshotsByKey) {
      const latestRow = latestByKey.get(key);
      if (!latestRow) continue;
      series.push(
        this.assembleWindowSeries(
          group.provider,
          group.accountKey,
          group.windowId,
          group.rows,
          latestRow,
          resetsByKey.get(key) ?? [],
          latestResetByKey.get(key),
          startMs,
          bucketMs,
          bucketCount,
          options.nowMs,
        ),
      );
    }

    return {
      generatedAt: new Date(options.nowMs).toISOString(),
      days,
      bucketHours,
      bucketMinutes,
      ...(series.some((s) => s.accountKey === CODEX_PASSIVE_ACCOUNT_KEY)
        ? { codexAccountCount: this.codexAccountCount() }
        : {}),
      series,
    };
  }

  private assembleWindowSeries(
    provider: QuotaProvider,
    accountKey: string,
    windowId: string,
    rows: readonly { capturedAtMs: number; remainingPct: number }[],
    latestRow: Record<string, unknown>,
    resets: readonly QuotaResetEvent[],
    latestResetRow: { detected_at_ms: number; reason: QuotaResetReason } | undefined,
    startMs: number,
    bucketMs: number,
    bucketCount: number,
    nowMs: number,
  ): QuotaWindowSeries {
    const buckets: Array<{
      bucketStartMs: number;
      bucketEndMs: number;
      remainingPct: number | null;
      minRemainingPct: number | null;
      maxRemainingPct: number | null;
      sampleCount: number;
      hasReset: boolean;
      resetReasons: Set<QuotaResetReason>;
    }> = Array.from({ length: bucketCount }, (_, index) => ({
      bucketStartMs: startMs + index * bucketMs,
      bucketEndMs: startMs + (index + 1) * bucketMs,
      remainingPct: null,
      minRemainingPct: null,
      maxRemainingPct: null,
      sampleCount: 0,
      hasReset: false,
      resetReasons: new Set(),
    }));

    for (const row of rows) {
      const idx = Math.floor((row.capturedAtMs - startMs) / bucketMs);
      if (idx < 0 || idx >= bucketCount) continue;
      const bucket = buckets[idx]!;
      bucket.remainingPct = row.remainingPct;
      bucket.minRemainingPct =
        bucket.minRemainingPct === null
          ? row.remainingPct
          : Math.min(bucket.minRemainingPct, row.remainingPct);
      bucket.maxRemainingPct =
        bucket.maxRemainingPct === null
          ? row.remainingPct
          : Math.max(bucket.maxRemainingPct, row.remainingPct);
      bucket.sampleCount += 1;
    }

    for (const reset of resets) {
      const idx = Math.floor((reset.detectedAtMs - startMs) / bucketMs);
      if (idx < 0 || idx >= bucketCount) continue;
      const bucket = buckets[idx]!;
      bucket.hasReset = true;
      bucket.resetReasons.add(reset.reason);
    }

    const durationSeconds =
      latestRow["duration_seconds"] == null ? null : Number(latestRow["duration_seconds"]);
    const rawNextResetAtMs = sanitizePositiveMs(
      latestRow["resets_at_ms"] == null ? null : Number(latestRow["resets_at_ms"]),
    );

    let mostRecentResetAtMs: number | null = latestResetRow
      ? sanitizePositiveMs(Number(latestResetRow.detected_at_ms))
      : null;
    let mostRecentResetReason: QuotaResetReason | null =
      mostRecentResetAtMs !== null && latestResetRow ? latestResetRow.reason : null;
    let mostRecentResetObserved = mostRecentResetAtMs !== null;

    if (mostRecentResetAtMs === null && rawNextResetAtMs !== null) {
      if (rawNextResetAtMs <= nowMs) {
        // The last snapshot's scheduled reset has already elapsed.
        mostRecentResetAtMs = rawNextResetAtMs;
        mostRecentResetReason = "scheduled";
        mostRecentResetObserved = false;
      } else if (durationSeconds !== null && durationSeconds > 0) {
        const inferred = rawNextResetAtMs - durationSeconds * 1000;
        if (inferred > 0 && inferred <= nowMs) {
          mostRecentResetAtMs = inferred;
          mostRecentResetReason = "scheduled";
          mostRecentResetObserved = false;
        }
      }
    }

    // Do not surface a stale past `resets_at` as "Next reset".
    const nextResetAtMs =
      rawNextResetAtMs !== null && rawNextResetAtMs > nowMs ? rawNextResetAtMs : null;

    const bars: QuotaBarPoint[] = buckets.map((bucket) => ({
      bucketStartMs: bucket.bucketStartMs,
      bucketEndMs: bucket.bucketEndMs,
      remainingPct: bucket.remainingPct,
      minRemainingPct: bucket.minRemainingPct,
      maxRemainingPct: bucket.maxRemainingPct,
      sampleCount: bucket.sampleCount,
      hasReset: bucket.hasReset,
      resetReasons: [...bucket.resetReasons],
    }));

    return {
      provider,
      accountKey,
      accountLabel:
        latestRow["account_label"] == null || String(latestRow["account_label"]).trim() === ""
          ? accountKey === "codex-passive"
            ? "Local history"
            : accountKey === "codex-local"
              ? "Codex"
              : accountKey
          : String(latestRow["account_label"]),
      planLabel: latestRow["plan_label"] == null ? null : String(latestRow["plan_label"]),
      windowId,
      windowLabel: String(latestRow["window_label"]),
      durationSeconds,
      currentRemainingPct: Number(latestRow["remaining_pct"]),
      historyThroughMs: Number(latestRow["captured_at_ms"]),
      mostRecentResetAtMs,
      mostRecentResetReason,
      mostRecentResetObserved,
      nextResetAtMs,
      bars,
      resets: [...resets],
    };
  }
}
