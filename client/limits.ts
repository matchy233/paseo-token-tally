// Ported from T3 Code (MIT, Copyright (c) 2026 T3 Tools Inc.): packages/shared/src/usageLimits.ts
// (pooling, pace and reset clocks). Paseo driver ids stand in for T3's ("claude" for "claudeAgent").

import type { AccountResetCredits } from "../shared/resetCredits.js";

const MINUTE = 60_000;

export type LimitWindowKind = "session" | "weekly" | "monthly" | "other";

export type LimitBalanceUnit = "usd" | "credits" | "requests" | "tokens";
export type LimitTone = "default" | "ok" | "warning" | "danger";

/** One structured metered balance, such as credits or extra usage. */
export interface LimitBalanceEntry {
  readonly id: string;
  readonly label: string;
  readonly shortLabel?: string | undefined;
  readonly used?: number | null | undefined;
  readonly remaining?: number | null | undefined;
  readonly limit?: number | null | undefined;
  readonly unit: LimitBalanceUnit;
  readonly resetsAt?: string | null | undefined;
  readonly tone?: LimitTone | undefined;
}

/** One usage window, as T3's `ServerProviderUsageWindow`. */
export interface LimitWindow {
  readonly id: string;
  readonly kind: LimitWindowKind;
  readonly label: string;
  /** Set only where `kind` cannot tell two of a provider's windows apart. */
  readonly shortLabel?: string | undefined;
  readonly usedPercent: number;
  readonly resetsAt?: string | undefined;
  readonly windowDurationMins?: number | undefined;
}

/** One signed-in account of a provider and the windows it reports. */
export interface LimitAccount {
  readonly key: string;
  readonly driver: string;
  /** Provider name for the section header, e.g. "Claude". */
  readonly providerLabel: string;
  /** Segment name, e.g. "Claude (Work)". */
  readonly displayName: string;
  /** What history keys this account on when `displayName` carries provider aliases. */
  readonly accountName?: string | undefined;
  /** The `usage.list` id a refresh names; absent for logins this plugin read itself. */
  readonly reportId?: string | undefined;
  /** Lowercased login email, when the account label names one. */
  readonly email: string | undefined;
  /** Plan tier for the capacity multipliers, e.g. "Max" (Claude) or "Pro 200" (Codex). */
  readonly plan: string | undefined;
  /** The plan as the provider words it, e.g. "Claude Pro Subscription". */
  readonly planLabel: string | undefined;
  /** Where Paseo read the account from, when it says. */
  readonly source: string | undefined;
  /** Banked resets, when this daemon is signed in to the account. */
  readonly resetCredits?: AccountResetCredits | undefined;
  /** Structured metered balances reported alongside this account's windows. */
  readonly balances?: readonly LimitBalanceEntry[] | undefined;
  readonly checkedAt: string;
  readonly windows: readonly LimitWindow[];
}

export interface LimitPoolMember {
  readonly account: LimitAccount;
  readonly window: LimitWindow;
  readonly refillPercent: number;
}

export interface LimitPoolReset {
  readonly member: LimitPoolMember;
  readonly at: number;
  readonly restoresPercent: number;
}

export type LimitPoolColumn =
  | LimitPoolMember
  | { readonly account: LimitAccount; readonly window: null };

export interface LimitPoolWindow {
  readonly id: string;
  readonly kind: LimitWindowKind;
  readonly label: string;
  readonly shortLabel?: string | undefined;
  readonly members: readonly LimitPoolMember[];
  readonly columns: readonly LimitPoolColumn[];
  readonly remainingPercent: number;
  readonly usedPercent: number;
  readonly pace: LimitPace | null;
  /** Projected milliseconds until the pool hits 0% at the current burn rate, when before reset. */
  readonly runsOutInMs: number | null;
  readonly resets: readonly LimitPoolReset[];
}

export interface LimitPool {
  readonly driver: string;
  readonly label: string;
  readonly accounts: readonly LimitAccount[];
  readonly windows: readonly LimitPoolWindow[];
}

export type LimitPace = "ahead" | "on" | "under";

const WINDOW_KIND_ORDER: Record<LimitWindowKind, number> = {
  session: 0,
  weekly: 1,
  monthly: 2,
  other: 3,
};

const byKind = (left: { kind: LimitWindowKind }, right: { kind: LimitWindowKind }) =>
  WINDOW_KIND_ORDER[left.kind] - WINDOW_KIND_ORDER[right.kind];

export function collectLimitPools(
  accounts: readonly LimitAccount[],
  now: number,
): readonly LimitPool[] {
  const byDriver = new Map<string, LimitAccount[]>();
  for (const account of accounts) {
    const list = byDriver.get(account.driver);
    if (list) list.push(account);
    else byDriver.set(account.driver, [account]);
  }
  return [...byDriver].map(([driver, members]) => {
    const sorted = sortAccounts(driver, members, now);
    return {
      driver,
      label: poolLabel(sorted),
      accounts: sorted,
      windows: poolWindows(sorted, now),
    };
  });
}

/** Accounts under different provider aliases share only their source's name. */
function poolLabel(accounts: readonly LimitAccount[]): string {
  const { providerLabel, source } = accounts[0]!;
  const shared = accounts.every((account) => account.providerLabel === providerLabel);
  return shared ? providerLabel : (source ?? providerLabel);
}

/** Accounts in the order their first (shortest) window becomes usable, then by name. */
function sortAccounts(
  driver: string,
  members: readonly LimitAccount[],
  now: number,
): LimitAccount[] {
  const orderWindow = members.flatMap((account) => account.windows).sort(byKind)[0];
  const orderReset = (account: LimitAccount) => {
    const found = account.windows.find(
      (candidate) => orderWindow && poolKey(driver, candidate) === poolKey(driver, orderWindow),
    );
    return (
      (found ? resetMillis(poolMember(account, found, now).window) : null) ??
      Number.POSITIVE_INFINITY
    );
  };
  return [...members].sort(
    (left, right) =>
      orderReset(left) - orderReset(right) ||
      accountSortName(left).localeCompare(accountSortName(right)) ||
      left.key.localeCompare(right.key),
  );
}

function accountSortName(account: LimitAccount): string {
  return account.displayName.toLowerCase();
}

const CODEX_PLAN_CAPACITY: Record<string, number> = { Plus: 1, "Pro 100": 5, "Pro 200": 20 };
// Claude's published plan multipliers describe the session allowance only.
const CLAUDE_SESSION_CAPACITY: Record<string, number> = { Pro: 1, Max: 5, Ultra: 20 };

function planCapacity(account: LimitAccount, kind: LimitWindowKind): number | undefined {
  if (!account.plan) return undefined;
  if (account.driver === "codex" && (kind === "session" || kind === "weekly")) {
    return CODEX_PLAN_CAPACITY[account.plan];
  }
  if (account.driver === "claude" && kind === "session") {
    return CLAUDE_SESSION_CAPACITY[account.plan];
  }
  return undefined;
}

// Codex ids name slots, so pool by kind; other drivers' ids identify distinct allowances.
function poolKey(driver: string, window: LimitWindow): string {
  return driver === "codex" ? window.kind : `${window.kind}:${window.id}`;
}

function spentWeeklyOf(account: LimitAccount, reported: LimitWindow): LimitWindow | undefined {
  if (reported.kind !== "session") return undefined;
  return account.windows.find(
    (candidate) =>
      candidate.usedPercent >= 100 &&
      (account.driver === "claude"
        ? candidate.id === "seven_day"
        : account.driver === "codex" && candidate.kind === "weekly"),
  );
}

/** A session blocked by a spent weekly quota counts as spent until whichever clock frees it. */
function poolMember(account: LimitAccount, reported: LimitWindow, now: number): LimitPoolMember {
  const spentWeekly = spentWeeklyOf(account, reported);
  if (!spentWeekly) return { account, window: reported, refillPercent: reported.usedPercent };

  const weeklyReset = resetMillis(spentWeekly);
  const sessionReset = resetMillis(reported);
  const cutoff = Math.max(now, Date.parse(account.checkedAt));
  let resetsAt: string | undefined;
  let refillPercent = 0;
  // A stale or missing clock cannot tell us when blocked quota becomes usable.
  if (
    weeklyReset !== null &&
    sessionReset !== null &&
    weeklyReset > cutoff &&
    sessionReset > cutoff
  ) {
    if (sessionReset <= weeklyReset) {
      resetsAt = spentWeekly.resetsAt;
      refillPercent = 100;
    } else if (reported.usedPercent >= 100) {
      resetsAt = reported.resetsAt;
      refillPercent = 100;
    } else {
      resetsAt = spentWeekly.resetsAt;
      refillPercent = 100 - Math.max(0, Math.min(100, reported.usedPercent));
    }
  }
  return {
    account,
    // Suppression is not session spending, so it has no session pace clock.
    window: { ...reported, usedPercent: 100, resetsAt, windowDurationMins: undefined },
    refillPercent,
  };
}

/** Neumaier compensated summation. */
function compensatedSum(values: readonly number[]): number {
  let sum = 0;
  let correction = 0;
  for (const value of values) {
    const next = sum + value;
    correction += Math.abs(sum) >= Math.abs(value) ? sum - next + value : value - next + sum;
    sum = next;
  }
  return sum + correction;
}

function groupMembers(
  accounts: readonly LimitAccount[],
  now: number,
): Map<string, LimitPoolMember[]> {
  const byKey = new Map<string, LimitPoolMember[]>();
  for (const account of accounts) {
    for (const reported of account.windows) {
      const member = poolMember(account, reported, now);
      const pooled = poolKey(account.driver, member.window);
      const key = byKey.get(pooled)?.some((seen) => seen.account === account)
        ? `${member.window.kind}:${member.window.id}`
        : pooled;
      const list = byKey.get(key);
      if (list) list.push(member);
      else byKey.set(key, [member]);
    }
  }
  return byKey;
}

/** One unknown plan makes the pool incomparable by plan, so every member then counts once. */
function memberWeights(
  members: readonly LimitPoolMember[],
  kind: LimitWindowKind,
): Map<LimitPoolMember, number> {
  const capacities = members.map((member) => planCapacity(member.account, kind));
  const weights = capacities.every((capacity) => capacity !== undefined)
    ? capacities
    : members.map(() => 1);
  return new Map(members.map((member, index) => [member, weights[index]!]));
}

/** Judge pace only for windows with reset clocks; others add spend without elapsed time. */
function pooledPace(
  members: readonly LimitPoolMember[],
  weightOf: Map<LimitPoolMember, number>,
  now: number,
): LimitPace | null {
  const timed = members.flatMap((member) => {
    const share = elapsedShare(member.window, now);
    return share === null
      ? []
      : [{ used: member.window.usedPercent, elapsed: share, weight: weightOf.get(member)! }];
  });
  if (timed.length === 0) return null;
  const timedWeight = timed.reduce((sum, entry) => sum + entry.weight, 0);
  const timedUsed = timed.reduce((sum, entry) => sum + entry.used * entry.weight, 0) / timedWeight;
  const meanElapsed =
    timed.reduce((sum, entry) => sum + entry.elapsed * entry.weight, 0) / timedWeight;
  return paceOfShares(timedUsed, meanElapsed);
}

interface TimedBurnSample {
  readonly used: number;
  readonly durationMs: number;
  readonly elapsedMs: number;
  readonly remainingWindowMs: number;
  readonly weight: number;
}

function collectTimedBurnSamples(
  members: readonly LimitPoolMember[],
  weightOf: Map<LimitPoolMember, number>,
  now: number,
): TimedBurnSample[] {
  return members.flatMap((member) => {
    const resetsAt = resetMillis(member.window);
    const mins = member.window.windowDurationMins;
    if (resetsAt === null || mins === undefined || mins <= 0 || resetsAt <= now) return [];
    const durationMs = mins * MINUTE;
    const remainingWindowMs = resetsAt - now;
    return [
      {
        used: member.window.usedPercent,
        durationMs,
        elapsedMs: Math.max(0, durationMs - remainingWindowMs),
        remainingWindowMs,
        weight: weightOf.get(member)!,
      },
    ];
  });
}

export interface CycleBounds {
  readonly startMs: number;
  readonly endMs: number;
  readonly durationMs: number;
}

/** Active cycle bounds `[resetsAt - duration, resetsAt]`, or null if no active cycle clock exists. */
export function memberCycleBounds(window: Clock, now: number): CycleBounds | null {
  const resetsAt = resetMillis(window);
  const mins = window.windowDurationMins;
  if (resetsAt === null || mins === undefined || mins <= 0 || resetsAt <= now) return null;
  const durationMs = mins * MINUTE;
  return { startMs: resetsAt - durationMs, endMs: resetsAt, durationMs };
}

/** Projects time until exhaustion for a single account using the same rate formula as pool totals. */
export function memberRunsOutInMs(member: LimitPoolMember, now: number): number | null {
  return pooledRunsOutInMs([member], new Map([[member, 1]]), now);
}

/**
 * Projects remaining allowance at reset when a single account's burn rate will not exhaust before
 * reset. Returns null if the account is projected to run out early, has 0%/100% usage, or has too
 * little elapsed time in the cycle.
 */
export function memberProjectedRemainingAtReset(
  member: LimitPoolMember,
  now: number,
): number | null {
  const bounds = memberCycleBounds(member.window, now);
  if (!bounds) return null;
  const used = member.window.usedPercent;
  if (used <= 0 || used >= 100) return null;
  const elapsedMs = Math.max(0, now - bounds.startMs);
  const minimumElapsed = Math.max(MINUTE, Math.min(bounds.durationMs * 0.01, 60 * MINUTE));
  if (elapsedMs < minimumElapsed) return null;
  const projectedUsed = (used / elapsedMs) * bounds.durationMs;
  if (!Number.isFinite(projectedUsed) || projectedUsed >= 100) return null;
  return Math.round(Math.max(0, Math.min(100, 100 - projectedUsed)));
}

/** Projects time until exhaustion when average burn rate would run out before reset. */
function pooledRunsOutInMs(
  members: readonly LimitPoolMember[],
  weightOf: Map<LimitPoolMember, number>,
  now: number,
): number | null {
  const timed = collectTimedBurnSamples(members, weightOf, now);
  if (timed.length === 0) return null;
  const timedWeight = timed.reduce((sum, entry) => sum + entry.weight, 0);
  const avg = (pick: (entry: TimedBurnSample) => number) =>
    timed.reduce((sum, entry) => sum + pick(entry) * entry.weight, 0) / timedWeight;
  const used = avg((entry) => entry.used);
  if (used <= 0 || used >= 100) return null;
  const durationMs = avg((entry) => entry.durationMs);
  const elapsedMs = avg((entry) => entry.elapsedMs);
  const remainingWindowMs = avg((entry) => entry.remainingWindowMs);
  const minimumElapsed = Math.max(MINUTE, Math.min(durationMs * 0.01, 60 * MINUTE));
  if (elapsedMs < minimumElapsed || (used / elapsedMs) * durationMs <= 100) return null;
  const runsOutInMs = ((100 - used) / used) * elapsedMs;
  if (!Number.isFinite(runsOutInMs) || runsOutInMs <= 0 || runsOutInMs >= remainingWindowMs) {
    return null;
  }
  return Math.round(runsOutInMs);
}

function pooledResets(
  members: readonly LimitPoolMember[],
  weightOf: Map<LimitPoolMember, number>,
  totalWeight: number,
): LimitPoolReset[] {
  return members
    .flatMap((member) => {
      const at = resetMillis(member.window);
      if (at === null) return [];
      const restoresPercent = Math.round(
        (member.refillPercent * weightOf.get(member)!) / totalWeight,
      );
      return [{ member, at, restoresPercent }];
    })
    .sort((left, right) => left.at - right.at);
}

function poolWindow(
  key: string,
  members: readonly LimitPoolMember[],
  accounts: readonly LimitAccount[],
  now: number,
): LimitPoolWindow {
  const memberByAccount = new Map(members.map((member) => [member.account.key, member]));
  const first = members[0]!;
  const weightOf = memberWeights(members, first.window.kind);
  const totalWeight = [...weightOf.values()].reduce((sum, weight) => sum + weight, 0);
  // Sum in value order so reset order cannot change the rounded result.
  const usedPercent =
    compensatedSum(
      members
        .map((member) => member.window.usedPercent * weightOf.get(member)!)
        .sort((a, b) => a - b),
    ) / totalWeight;
  return {
    id: first.account.driver === "codex" ? key : first.window.id,
    kind: first.window.kind,
    label: first.window.label,
    shortLabel: first.window.shortLabel,
    members,
    columns: accounts.map(
      (account) => memberByAccount.get(account.key) ?? { account, window: null },
    ),
    usedPercent: Math.round(usedPercent),
    remainingPercent: Math.round(100 - usedPercent),
    pace: pooledPace(members, weightOf, now),
    runsOutInMs: pooledRunsOutInMs(members, weightOf, now),
    resets: pooledResets(members, weightOf, totalWeight),
  };
}

function poolWindows(accounts: readonly LimitAccount[], now: number): readonly LimitPoolWindow[] {
  return [...groupMembers(accounts, now)]
    .map(([key, members]) => poolWindow(key, members, accounts, now))
    .sort(byKind);
}

const antigravityFamily = (id: string) => id.replace(/-(5h|weekly|quota)$/, "");

/** Antigravity rows read Gemini first, then each model family's session before its weekly. */
export function displayLimitWindows(pool: LimitPool): readonly LimitPoolWindow[] {
  if (pool.driver !== "antigravity") return pool.windows;
  return [...pool.windows].sort(
    (left, right) =>
      Number(!left.id.startsWith("gemini-")) - Number(!right.id.startsWith("gemini-")) ||
      antigravityFamily(left.id).localeCompare(antigravityFamily(right.id)) ||
      byKind(left, right),
  );
}

export type LimitDisplayMode = "remaining" | "used";

export function remainingPercent(window: Pick<LimitWindow, "usedPercent">): number {
  return Math.round(100 - Math.max(0, Math.min(100, window.usedPercent)));
}

export function limitDisplayPercent(remainingPct: number, mode: LimitDisplayMode): number {
  const clamped = Math.max(0, Math.min(100, remainingPct));
  return Math.round(mode === "used" ? 100 - clamped : clamped);
}

function resetMillis(window: Pick<LimitWindow, "resetsAt">): number | null {
  if (window.resetsAt === undefined) return null;
  const at = Date.parse(window.resetsAt);
  return Number.isFinite(at) ? at : null;
}

type Clock = Pick<LimitWindow, "resetsAt" | "windowDurationMins">;

export function elapsedShare(window: Clock, now: number): number | null {
  const resetsAt = resetMillis(window);
  if (resetsAt === null || window.windowDurationMins === undefined) return null;
  const length = window.windowDurationMins * MINUTE;
  if (length <= 0) return null;
  return Math.max(0, Math.min(1, (length - (resetsAt - now)) / length));
}

/** Bars show quota remaining, so even pace tracks time remaining. */
export function paceRemainingPercent(window: Clock, now: number): number | null {
  const elapsed = elapsedShare(window, now);
  return elapsed === null ? null : Math.round((1 - elapsed) * 100);
}

/** Even pace position on the 0–100% bar in either remaining or used display mode. */
export function paceDisplayPercent(
  window: Clock,
  now: number,
  mode: LimitDisplayMode,
): number | null {
  const elapsed = elapsedShare(window, now);
  if (elapsed === null) return null;
  return Math.round((mode === "used" ? elapsed : 1 - elapsed) * 100);
}

export function paceOf(
  window: Clock & Pick<LimitWindow, "usedPercent">,
  now: number,
): LimitPace | null {
  const elapsed = elapsedShare(window, now);
  return elapsed === null ? null : paceOfShares(window.usedPercent, elapsed);
}

function paceOfShares(usedPercent: number, elapsed: number): LimitPace {
  const gap = usedPercent - elapsed * 100;
  if (gap > 5) return "ahead";
  if (gap < -5) return "under";
  return "on";
}

export type ResetCountdown =
  | { readonly kind: "now" }
  | { readonly kind: "momentarily" }
  | { readonly kind: "in"; readonly ms: number };

export function resetCountdown(
  window: Pick<LimitWindow, "resetsAt">,
  now: number,
): ResetCountdown | null {
  const resetsAt = resetMillis(window);
  if (resetsAt === null) return null;
  if (resetsAt <= now) return { kind: "now" };
  if (resetsAt - now < MINUTE) return { kind: "momentarily" };
  return { kind: "in", ms: resetsAt - now };
}
