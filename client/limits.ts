// Ported from T3 Code (MIT, Copyright (c) 2026 T3 Tools Inc.): packages/shared/src/usageLimits.ts
// (pooling, pace and reset clocks). Paseo driver ids stand in for T3's ("claude" for "claudeAgent").
import type { AccountResetCredits } from "../shared/resetCredits.js";
import type { UsageBalanceReading } from "./usageReports.js";

const MINUTE = 60_000;

const WINDOW_KINDS = ["session", "weekly", "monthly", "other"] as const;
export type LimitWindowKind = (typeof WINDOW_KINDS)[number];

/** A metered balance, such as credits or extra usage, with figures that are numbers or missing. */
export type LimitBalanceEntry = Omit<UsageBalanceReading, "used" | "remaining" | "limit"> &
  Readonly<Record<"used" | "remaining" | "limit", number | null>>;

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

/** The login a card or a segment stands for. */
export interface LimitLogin {
  readonly key: string;
  readonly driver: string;
  /** Provider name for the section header, e.g. "Claude". */
  readonly providerLabel: string;
  /** Segment name, e.g. "Claude (Work)". */
  readonly displayName: string;
  /** The `usage.list` id a refresh names; absent for logins this plugin read itself. */
  readonly reportId?: string | undefined;
}

/** One signed-in account of a provider and the windows it reports. */
export interface LimitAccount extends LimitLogin {
  /** What history keys this account on when `displayName` carries provider aliases. */
  readonly accountName?: string | undefined;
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
  LimitPoolMember | { readonly account: LimitAccount; readonly window: null };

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

const byKind = (left: { kind: LimitWindowKind }, right: { kind: LimitWindowKind }) =>
  WINDOW_KINDS.indexOf(left.kind) - WINDOW_KINDS.indexOf(right.kind);

function addTo<Value>(lists: Map<string, Value[]>, key: string, value: Value) {
  const list = lists.get(key);
  if (list) list.push(value);
  else lists.set(key, [value]);
}

export function collectLimitPools(
  accounts: readonly LimitAccount[],
  now: number,
): readonly LimitPool[] {
  const byDriver = new Map<string, LimitAccount[]>();
  for (const account of accounts) addTo(byDriver, account.driver, account);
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
  const [first] = members.flatMap(({ windows }) => windows).sort(byKind);
  const resetOf = (account: LimitAccount) => {
    const window = account.windows.find(
      (candidate) => first && poolKey(driver, candidate) === poolKey(driver, first),
    );
    return (window && parseTime(poolMember(account, window, now).window.resetsAt)) ?? Infinity;
  };
  const nameOf = ({ displayName }: LimitAccount) => displayName.toLowerCase();
  return [...members].sort(
    (left, right) =>
      // Two missing resets are Infinity - Infinity, which is NaN and so falls through.
      resetOf(left) - resetOf(right) ||
      nameOf(left).localeCompare(nameOf(right)) ||
      left.key.localeCompare(right.key),
  );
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

  const weeklyReset = parseTime(spentWeekly.resetsAt);
  const sessionReset = parseTime(reported.resetsAt);
  const cutoff = Math.max(now, Date.parse(account.checkedAt));
  let resetsAt: string | undefined;
  let refillPercent = 0;
  // A stale or missing clock cannot tell us when blocked quota becomes usable.
  if (weeklyReset && sessionReset && weeklyReset > cutoff && sessionReset > cutoff) {
    const spent = reported.usedPercent >= 100;
    const sessionLast = sessionReset > weeklyReset;
    resetsAt = sessionLast && spent ? reported.resetsAt : spentWeekly.resetsAt;
    refillPercent = sessionLast && !spent ? 100 - Math.max(0, reported.usedPercent) : 100;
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
      addTo(byKey, key, member);
    }
  }
  return byKey;
}

interface Weighted {
  readonly weight: number;
}

interface WeightedMember extends Weighted {
  readonly member: LimitPoolMember;
}

/** One unknown plan makes the pool incomparable by plan, so every member then counts once. */
function weighMembers(
  members: readonly LimitPoolMember[],
  kind: LimitWindowKind,
): WeightedMember[] {
  const capacities = members.map(({ account }) => planCapacity(account, kind));
  const comparable = capacities.every((capacity) => capacity !== undefined);
  return members.map((member, index) => ({ member, weight: comparable ? capacities[index]! : 1 }));
}

const totalWeight = (entries: readonly Weighted[]) =>
  entries.reduce((sum, { weight }) => sum + weight, 0);

const weightedMean = <Entry extends Weighted>(
  entries: readonly Entry[],
  pick: (entry: Entry) => number,
) => entries.reduce((sum, entry) => sum + pick(entry) * entry.weight, 0) / totalWeight(entries);

/** Judge pace only for windows with reset clocks; others add spend without elapsed time. */
function pooledPace(members: readonly WeightedMember[], now: number): LimitPace | null {
  const timed = members.flatMap(({ member: { window }, weight }) => {
    const elapsed = elapsedShare(window, now);
    return elapsed === null ? [] : [{ used: window.usedPercent, elapsed, weight }];
  });
  if (timed.length === 0) return null;
  const gap =
    weightedMean(timed, ({ used }) => used) - weightedMean(timed, ({ elapsed }) => elapsed) * 100;
  return gap > 5 ? "ahead" : gap < -5 ? "under" : "on";
}

export interface CycleBounds {
  readonly startMs: number;
  readonly endMs: number;
  readonly durationMs: number;
}

type Clock = Pick<LimitWindow, "resetsAt" | "windowDurationMins">;

function cycleOf({ resetsAt, windowDurationMins = 0 }: Clock): CycleBounds | null {
  const endMs = parseTime(resetsAt);
  const durationMs = windowDurationMins * MINUTE;
  return endMs === null || durationMs <= 0
    ? null
    : { startMs: endMs - durationMs, endMs, durationMs };
}

/** The running cycle `[resetsAt - duration, resetsAt]`, or null when no clock says there is one. */
export function memberCycleBounds(window: Clock, now: number): CycleBounds | null {
  const cycle = cycleOf(window);
  return cycle && cycle.endMs > now ? cycle : null;
}

/** What the spending so far makes of a whole cycle, in percent; null while too little has passed. */
function projectedUse(used: number, elapsedMs: number, durationMs: number): number | null {
  const least = Math.max(MINUTE, Math.min(durationMs * 0.01, 60 * MINUTE));
  if (used <= 0 || used >= 100 || elapsedMs < least) return null;
  return (used / elapsedMs) * durationMs;
}

/** Projects time until exhaustion when the average burn rate would run out before reset. */
function pooledRunsOutInMs(members: readonly WeightedMember[], now: number): number | null {
  const timed = members.flatMap(({ member: { window }, weight }) => {
    const cycle = memberCycleBounds(window, now);
    return cycle ? [{ ...cycle, used: window.usedPercent, weight }] : [];
  });
  if (timed.length === 0) return null;
  const used = weightedMean(timed, (entry) => entry.used);
  const elapsedMs = weightedMean(timed, ({ startMs }) => Math.max(0, now - startMs));
  const projected = projectedUse(
    used,
    elapsedMs,
    weightedMean(timed, (entry) => entry.durationMs),
  );
  if (projected === null || projected <= 100) return null;
  const runsOutInMs = ((100 - used) / used) * elapsedMs;
  const resetsInMs = weightedMean(timed, ({ endMs }) => endMs - now);
  return runsOutInMs < resetsInMs ? Math.round(runsOutInMs) : null;
}

/** Projects time until exhaustion for a single account using the same rate formula as pool totals. */
export function memberRunsOutInMs(member: LimitPoolMember, now: number): number | null {
  return pooledRunsOutInMs([{ member, weight: 1 }], now);
}

/** What an account has left at its reset, or null when it runs out before or it is too early to say. */
export function memberProjectedRemainingAtReset(
  { window }: LimitPoolMember,
  now: number,
): number | null {
  const cycle = memberCycleBounds(window, now);
  const projected =
    cycle && projectedUse(window.usedPercent, Math.max(0, now - cycle.startMs), cycle.durationMs);
  return projected === null || projected >= 100 ? null : Math.round(100 - projected);
}

function pooledResets(members: readonly WeightedMember[]): LimitPoolReset[] {
  const total = totalWeight(members);
  return members
    .flatMap(({ member, weight }) => {
      const at = parseTime(member.window.resetsAt);
      const restoresPercent = Math.round((member.refillPercent * weight) / total);
      return at === null ? [] : [{ member, at, restoresPercent }];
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
  const { account, window } = members[0]!;
  const { kind, label, shortLabel } = window;
  const weighted = weighMembers(members, kind);
  // Sum in value order so reset order cannot change the rounded result.
  const used = weighted.map(({ member, weight }) => member.window.usedPercent * weight);
  const usedPercent = compensatedSum(used.sort((a, b) => a - b)) / totalWeight(weighted);
  return {
    id: account.driver === "codex" ? key : window.id,
    kind,
    label,
    shortLabel,
    members,
    columns: accounts.map(
      (account) => memberByAccount.get(account.key) ?? { account, window: null },
    ),
    usedPercent: Math.round(usedPercent),
    remainingPercent: Math.round(100 - usedPercent),
    pace: pooledPace(weighted, now),
    runsOutInMs: pooledRunsOutInMs(weighted, now),
    resets: pooledResets(weighted),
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

/** What a window has left or used, as the setting asks. */
export const shownPercent = (window: LimitWindow, mode: LimitDisplayMode) =>
  limitDisplayPercent(remainingPercent(window), mode);

export function parseTime(iso: string | null | undefined): number | null {
  const at = Date.parse(iso ?? "");
  return Number.isFinite(at) ? at : null;
}

export function elapsedShare(window: Clock, now: number): number | null {
  const cycle = cycleOf(window);
  return cycle && Math.max(0, Math.min(1, (now - cycle.startMs) / cycle.durationMs));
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
