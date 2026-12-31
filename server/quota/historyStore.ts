import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import type { DatabaseSync, SQLInputValue, StatementSync } from "node:sqlite";

import type {
  QuotaBarPoint,
  QuotaHistoryInput,
  QuotaHistoryOutput,
  QuotaProvider,
  QuotaResetEvent,
  QuotaResetReason,
  QuotaSnapshotInput,
  QuotaWindowSeries,
} from "../../shared/contracts/quota.js";
import type { AccountResetCredits } from "../../shared/contracts/resetCredits.js";
import { CODEX_PASSIVE_ACCOUNT_KEY, defaultAccountLabel, parseEpochMs } from "./normalize.js";

const MINUTE_MS = 60 * 1000;
const DAY_MS = 24 * 60 * MINUTE_MS;
const RESET_JITTER_MS = MINUTE_MS;
/** How far a redemption may lie outside the two snapshots whose change it explains. */
const CREDIT_SLACK_MS = 5 * MINUTE_MS;
const REBOUND_PCT = 15;
const SCHEDULED_REBOUND_PCT = 5;
const DEFAULT_RETENTION_DAYS = 180;

const SCHEMA = `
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
`;

// An unchanged row reports no change, so replaying a snapshot does not detect resets again.
const UPSERT_SNAPSHOT = `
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
`;

const IN_SERIES = "provider = ? AND account_key = ? AND window_id = ?";
const SERIES_COLUMNS = "provider, account_key AS accountKey, window_id AS windowId";
const POINT_COLUMNS =
  "captured_at_ms AS capturedAtMs, remaining_pct AS remainingPct, resets_at_ms AS resetsAtMs";
const RESET_COLUMNS = `
  ${SERIES_COLUMNS}, detected_at_ms AS detectedAtMs,
  previous_resets_at_ms AS previousResetsAtMs, new_resets_at_ms AS newResetsAtMs,
  before_remaining_pct AS beforeRemainingPct, after_remaining_pct AS afterRemainingPct, reason
`;

type Series = Pick<QuotaResetEvent, "provider" | "accountKey" | "windowId">;
type Point = Pick<QuotaSnapshotInput, "capturedAtMs" | "remainingPct" | "resetsAtMs">;
type LatestSnapshot = Point &
  Pick<QuotaWindowSeries, "planLabel" | "windowLabel" | "durationSeconds"> & {
    readonly accountLabel: string | null;
  };

export type SqliteDatabaseSyncCtor = new (location: string) => DatabaseSync;

export interface CreditRedemptionMarker {
  readonly provider: QuotaProvider;
  readonly accountKey: string;
  readonly atMs: number;
}

/** Loaded on use: the server bundle must start in a runtime without `node:sqlite`. */
export function loadBuiltinSqliteDatabaseSync(): SqliteDatabaseSyncCtor | null {
  try {
    return process.getBuiltinModule("node:sqlite").DatabaseSync;
  } catch {
    return null;
  }
}

function openDatabase(path: string, load = loadBuiltinSqliteDatabaseSync): DatabaseSync {
  const Database = load();
  if (Database === null) throw new Error("node:sqlite is unavailable in this runtime");
  if (path !== ":memory:") NodeFS.mkdirSync(NodePath.dirname(path), { recursive: true });
  return new Database(path);
}

const clamp = (value: number, min: number, max: number): number =>
  Math.max(min, Math.min(max, value));

const storedPct = (value: number): number =>
  Number.isFinite(value) ? clamp(Math.round(value * 10) / 10, 0, 100) : 0;

const storedMs = (value: number | null | undefined): number | null =>
  Number.isFinite(value) && Number(value) > 0 ? Math.round(Number(value)) : null;

const storedAccountKey = (value: string): string => value.trim().toLowerCase() || "default";

const seriesKey = ({ provider, accountKey, windowId }: Series) =>
  [provider, accountKey, windowId] as const;

export function defaultBucketHoursForDays(days: number): number {
  if (days <= 1) return 1;
  if (days <= 7) return 4;
  return 12;
}

const explains = (prev: Point, next: Point) => (redeemedAtMs: number) =>
  redeemedAtMs >= prev.capturedAtMs - CREDIT_SLACK_MS &&
  redeemedAtMs <= next.capturedAtMs + CREDIT_SLACK_MS;

/** The reset between two consecutive snapshots of one window, if there was one. */
export function detectQuotaResetTransition(
  prev: Series & Point,
  next: Point,
  creditRedemptions: readonly number[] = [],
): QuotaResetEvent | null {
  if (next.capturedAtMs <= prev.capturedAtMs) return null;
  const { resetsAtMs } = prev;
  const gainedPct = next.remainingPct - prev.remainingPct;
  const rolledForward =
    resetsAtMs !== null &&
    next.resetsAtMs !== null &&
    next.resetsAtMs > resetsAtMs + RESET_JITTER_MS;
  const isDue = resetsAtMs !== null && next.capturedAtMs >= resetsAtMs - RESET_JITTER_MS;
  const passedReset =
    resetsAtMs !== null && prev.capturedAtMs < resetsAtMs && resetsAtMs <= next.capturedAtMs;

  let reason: QuotaResetReason;
  if (
    (rolledForward || gainedPct >= SCHEDULED_REBOUND_PCT) &&
    creditRedemptions.some(explains(prev, next))
  ) {
    reason = "credit_redeemed";
  } else if (rolledForward ? isDue : passedReset && gainedPct >= SCHEDULED_REBOUND_PCT) {
    reason = "scheduled";
  } else if (rolledForward || gainedPct >= REBOUND_PCT) {
    reason = "rebound";
  } else {
    return null;
  }

  const wasOnTime =
    resetsAtMs !== null && prev.capturedAtMs <= resetsAtMs && resetsAtMs <= next.capturedAtMs;
  return {
    provider: prev.provider,
    accountKey: prev.accountKey,
    windowId: prev.windowId,
    detectedAtMs: reason === "scheduled" && wasOnTime ? resetsAtMs : next.capturedAtMs,
    previousResetsAtMs: resetsAtMs,
    newResetsAtMs: next.resetsAtMs,
    beforeRemainingPct: prev.remainingPct,
    afterRemainingPct: next.remainingPct,
    reason,
  };
}

/** The answer to `input` without any series. */
export function emptyQuotaHistory(nowMs: number, input: QuotaHistoryInput) {
  const days = clamp(Math.round(input.days ?? 30), 1, 90);
  const bucketMinutes =
    input.bucketMinutes === undefined
      ? (input.bucketHours ?? defaultBucketHoursForDays(days)) * 60
      : clamp(Math.round(input.bucketMinutes), 5, 24 * 60);
  return {
    generatedAt: new Date(nowMs).toISOString(),
    days,
    bucketHours: Math.max(1, Math.round(bucketMinutes / 60)),
    bucketMinutes,
    series: [],
  };
}

function historyBars(
  points: readonly Point[],
  resets: readonly QuotaResetEvent[],
  { startMs, bucketMs, count }: { startMs: number; bucketMs: number; count: number },
): QuotaBarPoint[] {
  const bars = Array.from({ length: count }, (_, index): QuotaBarPoint => ({
    bucketStartMs: startMs + index * bucketMs,
    bucketEndMs: startMs + (index + 1) * bucketMs,
    remainingPct: null,
    minRemainingPct: null,
    maxRemainingPct: null,
    sampleCount: 0,
    hasReset: false,
    resetReasons: [],
  }));
  // Undefined for the end of the range, where the next bar would start.
  const barAt = (atMs: number) => bars[Math.floor((atMs - startMs) / bucketMs)];
  for (const { capturedAtMs, remainingPct } of points) {
    const bar = barAt(capturedAtMs);
    if (bar === undefined) continue;
    bar.remainingPct = remainingPct;
    bar.minRemainingPct = Math.min(bar.minRemainingPct ?? remainingPct, remainingPct);
    bar.maxRemainingPct = Math.max(bar.maxRemainingPct ?? remainingPct, remainingPct);
    bar.sampleCount += 1;
  }
  for (const { detectedAtMs, reason } of resets) {
    const bar = barAt(detectedAtMs);
    if (bar === undefined) continue;
    bar.hasReset = true;
    if (!bar.resetReasons.includes(reason)) bar.resetReasons.push(reason);
  }
  return bars;
}

/** When the window last reset according to its latest snapshot's schedule. */
function lastScheduledReset(
  { resetsAtMs, durationSeconds }: LatestSnapshot,
  nowMs: number,
): number | null {
  if (resetsAtMs === null || resetsAtMs <= nowMs) return resetsAtMs;
  const startedAtMs = resetsAtMs - (durationSeconds || Infinity) * 1000;
  return startedAtMs > 0 && startedAtMs <= nowMs ? startedAtMs : null;
}

export class QuotaHistoryStore {
  private readonly db: DatabaseSync;
  private readonly ownsDb: boolean;
  private readonly statements = new Map<string, StatementSync>();
  private codexHomes: number | null = 1;

  constructor(
    source:
      | string
      | { readonly db: DatabaseSync; readonly ownsDb?: boolean }
      | { readonly path: string; readonly loadSqlite?: () => SqliteDatabaseSyncCtor | null },
    private readonly retentionDays = DEFAULT_RETENTION_DAYS,
  ) {
    const given = typeof source === "string" ? { path: source } : source;
    this.ownsDb = "path" in given || (given.ownsDb ?? false);
    this.db = "path" in given ? openDatabase(given.path, given.loadSqlite) : given.db;
    try {
      this.db.exec(SCHEMA);
      this.mergeClaudeWeeklyWindows();
      this.redetectEarlyScheduledResets();
    } catch (error) {
      try {
        this.close();
      } catch {
        // The first error says more.
      }
      throw error;
    }
  }

  private prepared(sql: string): StatementSync {
    let statement = this.statements.get(sql);
    if (statement === undefined) {
      statement = this.db.prepare(sql);
      // The caller's database may be set to answer with BigInts.
      statement.setReadBigInts(false);
      this.statements.set(sql, statement);
    }
    return statement;
  }

  private all<Row>(sql: string, ...values: readonly SQLInputValue[]): Row[] {
    return this.prepared(sql).all(...values) as unknown as Row[];
  }

  private get<Row>(sql: string, ...values: readonly SQLInputValue[]): Row | undefined {
    return this.prepared(sql).get(...values) as Row | undefined;
  }

  /** Returns how many rows changed. */
  private run(sql: string, ...values: readonly SQLInputValue[]): number {
    return Number(this.prepared(sql).run(...values).changes);
  }

  /** A savepoint, unlike `BEGIN`, also works in a transaction that the database's owner has open. */
  private transaction<T>(work: () => T): T {
    this.db.exec("SAVEPOINT quota");
    try {
      const result = work();
      this.db.exec("RELEASE quota");
      return result;
    } catch (error) {
      this.db.exec("ROLLBACK TO quota; RELEASE quota");
      throw error;
    }
  }

  /** Earlier versions could store a reset as scheduled although the window still had time left. */
  private redetectEarlyScheduledResets(): void {
    const early = this.all<Series>(
      `SELECT DISTINCT ${SERIES_COLUMNS} FROM quota_resets
       WHERE reason = 'scheduled' AND detected_at_ms < previous_resets_at_ms - ?`,
      RESET_JITTER_MS,
    );
    if (early.length === 0) return;
    this.transaction(() => {
      for (const series of early) this.detectResets(series);
    });
  }

  /** Earlier versions stored Claude's `seven_day` window as `weekly` too. */
  private mergeClaudeWeeklyWindows(): void {
    const isWeekly = "provider = 'claude' AND window_id = 'weekly'";
    const accounts = this.all<Pick<Series, "accountKey">>(
      `SELECT account_key AS accountKey FROM quota_snapshots WHERE ${isWeekly}
       UNION SELECT account_key FROM quota_resets WHERE ${isWeekly}`,
    ).map(({ accountKey }) => accountKey);
    if (accounts.length === 0) return;
    this.transaction(() => {
      const redeemed = this.all<QuotaResetEvent>(
        `SELECT ${RESET_COLUMNS} FROM quota_resets
         WHERE provider = 'claude' AND window_id IN ('weekly', 'seven_day')
           AND reason = 'credit_redeemed'
         ORDER BY window_id = 'seven_day'`,
      ).filter(({ accountKey }) => accounts.includes(accountKey));
      this.db.exec(`
        UPDATE OR IGNORE quota_snapshots SET window_id = 'seven_day' WHERE ${isWeekly};
        DELETE FROM quota_snapshots WHERE ${isWeekly};
        DELETE FROM quota_resets WHERE ${isWeekly};
      `);
      for (const { detectedAtMs, ...account } of redeemed) {
        this.insertRedemption({ ...account, atMs: detectedAtMs });
      }
      for (const accountKey of accounts) {
        this.detectResets({ provider: "claude", accountKey, windowId: "seven_day" });
      }
      for (const reset of redeemed) this.insertReset({ ...reset, windowId: "seven_day" });
    });
  }

  hasAnySnapshots(): boolean {
    return this.get("SELECT 1 FROM quota_snapshots LIMIT 1") !== undefined;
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
    const { emails, extraHomes } = this.get<{ emails: number; extraHomes: number }>(`
      WITH owners AS (
        SELECT account_key FROM quota_snapshots WHERE provider = 'codex' GROUP BY account_key
        UNION SELECT account_key FROM quota_credit_redemptions WHERE provider = 'codex'
        UNION SELECT account_key FROM quota_credit_balances WHERE provider = 'codex'
      )
      SELECT COUNT(*) FILTER (WHERE instr(account_key, '@') > 0) AS emails,
             COUNT(*) FILTER (WHERE account_key GLOB 'codex-passive:*') AS extraHomes
      FROM owners
    `)!;
    return Math.max(this.codexHomes, emails, 1 + extraHomes);
  }

  /** The account whose series also show what happened to `accountKey`: itself when there is none. */
  private passiveTwin({ provider, accountKey }: Omit<Series, "windowId">): string {
    return provider === "codex" && this.codexAccountCount() === 1
      ? CODEX_PASSIVE_ACCOUNT_KEY
      : accountKey;
  }

  private redemptions({ provider, accountKey }: Series): number[] {
    const isOnlyAccount =
      accountKey === CODEX_PASSIVE_ACCOUNT_KEY &&
      provider === "codex" &&
      this.codexAccountCount() === 1;
    return this.all<{ atMs: number }>(
      `SELECT at_ms AS atMs FROM quota_credit_redemptions
       WHERE provider = ? AND (? OR account_key = ?) ORDER BY at_ms`,
      provider,
      Number(isOnlyAccount),
      accountKey,
    ).map(({ atMs }) => atMs);
  }

  private insertReset(reset: QuotaResetEvent): void {
    this.run(
      `INSERT OR REPLACE INTO quota_resets (
         provider, account_key, window_id, detected_at_ms, previous_resets_at_ms,
         new_resets_at_ms, before_remaining_pct, after_remaining_pct, reason
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ...seriesKey(reset),
      reset.detectedAtMs,
      reset.previousResetsAtMs,
      reset.newResetsAtMs,
      reset.beforeRemainingPct,
      reset.afterRemainingPct,
      reset.reason,
    );
  }

  /** Stores the resets between consecutive points and returns how many there were. */
  private insertResets(series: Series, points: readonly Point[], redeemed: number[]): number {
    let inserted = 0;
    for (let index = 1; index < points.length; index += 1) {
      const prev = { ...series, ...points[index - 1]! };
      const next = points[index]!;
      const reset = detectQuotaResetTransition(prev, next, redeemed);
      if (reset === null) continue;
      if (reset.reason === "credit_redeemed") {
        // One redemption explains one reset, not the next one as well.
        redeemed.splice(redeemed.findIndex(explains(prev, next)), 1);
      }
      this.insertReset(reset);
      inserted += 1;
    }
    return inserted;
  }

  /** Detects a series' resets again from all its snapshots. */
  private detectResets(series: Series): number {
    const points = this.all<Point>(
      `SELECT ${POINT_COLUMNS} FROM quota_snapshots WHERE ${IN_SERIES} ORDER BY captured_at_ms`,
      ...seriesKey(series),
    );
    this.run(`DELETE FROM quota_resets WHERE ${IN_SERIES}`, ...seriesKey(series));
    return this.insertResets(series, points, this.redemptions(series));
  }

  private insertRedemption({ provider, accountKey, atMs }: CreditRedemptionMarker): boolean {
    const added = this.run(
      "INSERT OR IGNORE INTO quota_credit_redemptions (provider, account_key, at_ms) VALUES (?, ?, ?)",
      provider,
      accountKey,
      Math.round(atMs),
    );
    return added > 0;
  }

  /** Returns the series whose resets the redemption can explain, none when it was known. */
  private redeemCredit(marker: CreditRedemptionMarker): Series[] {
    const owner = { ...marker, accountKey: storedAccountKey(marker.accountKey) };
    if (!this.insertRedemption(owner)) return [];
    return this.all<Series>(
      `SELECT DISTINCT ${SERIES_COLUMNS} FROM quota_snapshots
       WHERE provider = ? AND account_key IN (?, ?)`,
      owner.provider,
      owner.accountKey,
      this.passiveTwin(owner),
    );
  }

  recordCreditRedemption(marker: CreditRedemptionMarker): void {
    this.recordSnapshots([], marker);
  }

  /**
   * Remembers each account's banked resets. A count that drops before any could expire means one
   * was redeemed elsewhere. Returns how many redemptions were found this way.
   */
  observeResetCreditBalances(
    accounts: readonly AccountResetCredits[],
    observedAtMs: number,
  ): number {
    const nowMs = storedMs(observedAtMs);
    if (nowMs === null || accounts.length === 0) return 0;
    return this.transaction(() => {
      let inferred = 0;
      for (const { provider, email, availableCount, options } of accounts) {
        const accountKey = storedAccountKey(email ?? `${provider}-local`);
        const last = this.get<{ count: number; expiresAtMs: number | null; atMs: number }>(
          `SELECT available_count AS count, earliest_expires_at_ms AS expiresAtMs,
                  observed_at_ms AS atMs
           FROM quota_credit_balances WHERE provider = ? AND account_key = ?`,
          provider,
          accountKey,
        );
        if (last !== undefined && nowMs < last.atMs) continue;
        const mayHaveExpired = last?.expiresAtMs != null && last.expiresAtMs <= nowMs;
        if (last !== undefined && availableCount < last.count && !mayHaveExpired) {
          inferred += this.inferRedemption({ provider, accountKey, atMs: nowMs }, last.atMs);
        }
        const expiries = options.flatMap(({ expiresAt }) => parseEpochMs(expiresAt) ?? []);
        this.run(
          `INSERT OR REPLACE INTO quota_credit_balances (
             provider, account_key, available_count, earliest_expires_at_ms, observed_at_ms
           ) VALUES (?, ?, ?, ?, ?)`,
          provider,
          accountKey,
          availableCount,
          expiries.length === 0 ? null : Math.min(...expiries),
          nowMs,
        );
      }
      return inferred;
    });
  }

  /** Dates the redemption at the latest rebound since `sinceMs`, else at `marker.atMs`. */
  private inferRedemption(marker: CreditRedemptionMarker, sinceMs: number): number {
    const { provider, accountKey, atMs } = marker;
    const range = [sinceMs - CREDIT_SLACK_MS, atMs + CREDIT_SLACK_MS];
    const known = this.get(
      `SELECT 1 FROM quota_credit_redemptions
       WHERE provider = ? AND account_key = ? AND at_ms BETWEEN ? AND ? LIMIT 1`,
      provider,
      accountKey,
      ...range,
    );
    if (known !== undefined) return 0;
    const rebound = this.get<{ atMs: number }>(
      `SELECT detected_at_ms AS atMs FROM quota_resets
       WHERE provider = ? AND account_key IN (?, ?) AND reason = 'rebound'
         AND detected_at_ms BETWEEN ? AND ?
       ORDER BY account_key = ? DESC, detected_at_ms DESC LIMIT 1`,
      provider,
      accountKey,
      this.passiveTwin(marker),
      ...range,
      accountKey,
    );
    for (const series of this.redeemCredit({ ...marker, ...rebound })) this.detectResets(series);
    return 1;
  }

  /** Stores snapshots at their exact capture time and updates the resets of changed series. */
  recordSnapshots(
    snapshots: readonly QuotaSnapshotInput[],
    creditRedeemed?: CreditRedemptionMarker,
  ): { recorded: number; resetsDetected: number } {
    if (!creditRedeemed && snapshots.length === 0) return { recorded: 0, resetsDetected: 0 };
    return this.transaction(() => {
      interface Change {
        readonly series: Series;
        /** Stored before this call. */
        readonly latest?: Point | undefined;
        readonly added: Map<number, Point>;
        /** Whether something else than later points changed. */
        isRewritten: boolean;
      }
      const changes = new Map<string, Change>();
      const changeOf = (series: Series, change?: Pick<Change, "isRewritten">): Change => {
        const key = seriesKey(series).join("\0");
        let found = changes.get(key);
        if (found === undefined) {
          const latest = this.get<Point>(
            `SELECT ${POINT_COLUMNS} FROM quota_snapshots
             WHERE ${IN_SERIES} ORDER BY captured_at_ms DESC LIMIT 1`,
            ...seriesKey(series),
          );
          found = { series, latest, added: new Map(), isRewritten: false, ...change };
          changes.set(key, found);
        }
        return found;
      };
      if (creditRedeemed) {
        for (const series of this.redeemCredit(creditRedeemed)) {
          changeOf(series, { isRewritten: true });
        }
      }

      let recorded = 0;
      for (const snapshot of snapshots) {
        const capturedAtMs = storedMs(snapshot.capturedAtMs);
        if (capturedAtMs === null) continue;
        const { provider, windowId, durationSeconds } = snapshot;
        const series = { provider, accountKey: storedAccountKey(snapshot.accountKey), windowId };
        const change = changeOf(series);
        const point = {
          capturedAtMs,
          remainingPct: storedPct(snapshot.remainingPct),
          resetsAtMs: storedMs(snapshot.resetsAtMs),
        };
        const changed = this.run(
          UPSERT_SNAPSHOT,
          ...seriesKey(series),
          capturedAtMs,
          snapshot.accountLabel ?? null,
          snapshot.planLabel ?? null,
          snapshot.windowLabel,
          durationSeconds != null && durationSeconds > 0 ? Math.round(durationSeconds) : null,
          storedPct(snapshot.usedPct),
          point.remainingPct,
          point.resetsAtMs,
          snapshot.source,
        );
        if (changed === 0) continue;
        recorded += 1;
        change.isRewritten ||=
          change.added.has(capturedAtMs) || capturedAtMs <= (change.latest?.capturedAtMs ?? 0);
        change.added.set(capturedAtMs, point);
      }

      let resetsDetected = 0;
      for (const { series, latest, added, isRewritten } of changes.values()) {
        const points = [...(latest ? [latest] : []), ...added.values()].sort(
          (left, right) => left.capturedAtMs - right.capturedAtMs,
        );
        const mayBeRedeemed = () =>
          this.redemptions(series).some(
            (atMs) => atMs >= points[0]!.capturedAtMs - CREDIT_SLACK_MS,
          );
        if (isRewritten || (added.size > 0 && mayBeRedeemed())) {
          resetsDetected += this.detectResets(series);
        } else if (added.size > 0) {
          resetsDetected += this.insertResets(series, points, []);
        }
      }
      return { recorded, resetsDetected };
    });
  }

  prune(nowMs: number, retentionDays: number | null = this.retentionDays): void {
    if (retentionDays === null) return;
    const cutoffMs = nowMs - Math.max(1, retentionDays) * DAY_MS;
    this.run("DELETE FROM quota_snapshots WHERE captured_at_ms < ?", cutoffMs);
    this.run("DELETE FROM quota_resets WHERE detected_at_ms < ?", cutoffMs);
    this.run("DELETE FROM quota_credit_redemptions WHERE at_ms < ?", cutoffMs);
  }

  /** Every window with a snapshot in the range, as equally wide bars and reset markers. */
  queryHistory({
    nowMs,
    ...input
  }: QuotaHistoryInput & { readonly nowMs: number }): QuotaHistoryOutput {
    const history = emptyQuotaHistory(nowMs, input);
    const bucketMs = history.bucketMinutes * MINUTE_MS;
    const endMs = Math.ceil(nowMs / bucketMs) * bucketMs;
    const count = Math.max(1, Math.ceil((history.days * DAY_MS) / bucketMs));
    const range = [endMs - count * bucketMs, endMs] as const;
    return this.transaction(() => {
      const listed = this.all<Series>(
        `SELECT DISTINCT ${SERIES_COLUMNS} FROM quota_snapshots
         WHERE captured_at_ms BETWEEN ? AND ? AND (? IS NULL OR provider = ?)
         ORDER BY provider, account_key, window_id`,
        ...range,
        input.provider ?? null,
        input.provider ?? null,
      );
      const series: QuotaWindowSeries[] = [];
      for (const found of listed) {
        const key = seriesKey(found);
        const latest = this.get<LatestSnapshot>(
          `SELECT ${POINT_COLUMNS}, account_label AS accountLabel, plan_label AS planLabel,
                  window_label AS windowLabel, duration_seconds AS durationSeconds
           FROM quota_snapshots WHERE ${IN_SERIES} ORDER BY captured_at_ms DESC LIMIT 1`,
          ...key,
        )!;
        const points = this.all<Point>(
          `SELECT ${POINT_COLUMNS} FROM quota_snapshots
           WHERE ${IN_SERIES} AND captured_at_ms BETWEEN ? AND ? ORDER BY captured_at_ms`,
          ...key,
          ...range,
        );
        const resets = this.all<QuotaResetEvent>(
          `SELECT ${RESET_COLUMNS} FROM quota_resets
           WHERE ${IN_SERIES} AND detected_at_ms BETWEEN ? AND ? ORDER BY detected_at_ms`,
          ...key,
          ...range,
        ).map((reset) => ({ ...reset }));
        const observed = this.get<Pick<QuotaResetEvent, "detectedAtMs" | "reason">>(
          `SELECT detected_at_ms AS detectedAtMs, reason FROM quota_resets
           WHERE ${IN_SERIES} ORDER BY detected_at_ms DESC LIMIT 1`,
          ...key,
        );
        const scheduledAtMs = lastScheduledReset(latest, nowMs);
        const { accountLabel, planLabel, windowLabel, durationSeconds, resetsAtMs } = latest;
        series.push({
          provider: found.provider,
          accountKey: found.accountKey,
          accountLabel: accountLabel?.trim() ? accountLabel : defaultAccountLabel(found.accountKey),
          planLabel,
          windowId: found.windowId,
          windowLabel,
          durationSeconds,
          currentRemainingPct: latest.remainingPct,
          historyThroughMs: latest.capturedAtMs,
          mostRecentResetAtMs: observed?.detectedAtMs ?? scheduledAtMs,
          mostRecentResetReason: observed?.reason ?? (scheduledAtMs === null ? null : "scheduled"),
          mostRecentResetObserved: observed !== undefined,
          nextResetAtMs: resetsAtMs !== null && resetsAtMs > nowMs ? resetsAtMs : null,
          bars: historyBars(points, resets, { startMs: range[0], bucketMs, count }),
          resets,
        });
      }
      return {
        ...history,
        ...(series.some(({ accountKey }) => accountKey === CODEX_PASSIVE_ACCOUNT_KEY) && {
          codexAccountCount: this.codexAccountCount(),
        }),
        series,
      };
    });
  }
}
