import type { QuotaBarPoint, QuotaProvider, QuotaWindowSeries } from "../shared/contracts/quota.js";
import { knownProvider, normalizeQuotaWindowId } from "../shared/contracts/quotaSnapshots.js";
import type { LimitAccount, LimitPool, LimitPoolWindow, LimitWindowKind } from "./limits.js";
import { accountEmail } from "./resetCredits.js";

export type QuotaHistoryDays = 7 | 30;
export type WindowHistoryRange = "cycle" | "7" | "30";
export type WindowViewMode = "now" | "line" | "bar";

export interface MatchedAccountHistory {
  readonly account: LimitAccount;
  /** 1-based profile position matching the segment numbers on PoolBar. */
  readonly profileNumber: number;
  readonly series: QuotaWindowSeries | null;
}

const SHORT_WINDOW_MAX_MINS = 12 * 60;
const DAY_SECONDS = 24 * 3600;
const PASSIVE_CODEX = "codex-passive";

const DAY_RANGES = [
  { value: "7", label: "7d" },
  { value: "30", label: "30d" },
] as const;
const CYCLE_RANGES = [{ value: "cycle", label: "This week" }, ...DAY_RANGES] as const;

export const windowHistoryRangeOptions = (hasActiveCycle: boolean) =>
  hasActiveCycle ? CYCLE_RANGES : DAY_RANGES;

export const historyDaysForRange = (range: WindowHistoryRange): QuotaHistoryDays =>
  range === "30" ? 30 : 7;

const plain = (text: string) => text.trim().toLowerCase();

export function isShortLimitWindow({ id, kind, members }: LimitPoolWindow): boolean {
  const minutes = members[0]?.window.windowDurationMins ?? 0;
  return (
    kind === "session" ||
    (minutes > 0 && minutes <= SHORT_WINDOW_MAX_MINS) ||
    /^(five_hour|session)$|-5h$/.test(id.toLowerCase())
  );
}

function seriesKind({ windowId, durationSeconds }: QuotaWindowSeries): LimitWindowKind {
  const id = windowId.toLowerCase();
  if (/^(five_hour|session|primary)$|-5h$/.test(id)) return "session";
  if (/^(weekly|seven_day|secondary)$|-weekly$/.test(id)) return "weekly";
  if (/^monthly$|-monthly$/.test(id)) return "monthly";
  const seconds = durationSeconds ?? 0;
  if (seconds >= 28 * DAY_SECONDS) return "monthly";
  if (seconds >= 6 * DAY_SECONDS) return "weekly";
  return seconds > 0 && seconds <= SHORT_WINDOW_MAX_MINS * 60 ? "session" : "other";
}

function belongsToWindow(
  series: QuotaWindowSeries,
  provider: QuotaProvider,
  { id, kind, members }: LimitPoolWindow,
): boolean {
  if (series.provider !== provider) return false;
  const idOf = (windowId: string) => normalizeQuotaWindowId(provider, windowId).toLowerCase();
  const isMember = members.some(({ window }) => idOf(window.id) === idOf(series.windowId));
  if (provider !== "codex") return isMember || idOf(id) === idOf(series.windowId);
  // Of a single model's limit, which the pool window does not show.
  if (series.windowId.includes(":") || series.windowLabel.includes(" · ")) return false;
  return isMember || seriesKind(series) === kind;
}

function seriesEmail({ accountKey, accountLabel }: QuotaWindowSeries): string | undefined {
  const [key, label] = [plain(accountKey), plain(accountLabel)];
  if (key.includes("@")) return key;
  return accountEmail(accountLabel) ?? (label.includes("@") ? label : undefined);
}

function seriesOf(
  { email, accountName, displayName, key }: LimitAccount,
  provider: QuotaProvider,
  alone: boolean,
  candidates: readonly QuotaWindowSeries[],
): QuotaWindowSeries | undefined {
  const owner = email && plain(email);
  const keyed = (...keys: readonly string[]) =>
    candidates.find(({ accountKey }) => keys.includes(plain(accountKey)));
  return (
    (owner
      ? candidates.find(
          (series) => plain(series.accountKey) === owner || seriesEmail(series) === owner,
        )
      : undefined) ??
    keyed(plain(accountName ?? displayName), plain(key)) ??
    (alone ? keyed(provider, `${provider}-local`, "default") : undefined)
  );
}

function mergeBar(live: QuotaBarPoint, passive: QuotaBarPoint | undefined): QuotaBarPoint {
  if (!passive) return live;
  if (live.remainingPct === null) return passive;
  if (!passive.hasReset) return live;
  const resetReasons = [...new Set([...live.resetReasons, ...passive.resetReasons])];
  return { ...live, hasReset: true, resetReasons };
}

function hasBetterReset(live: QuotaWindowSeries, passive: QuotaWindowSeries): boolean {
  if (passive.mostRecentResetAtMs === null) return false;
  if (live.mostRecentResetAtMs === null) return true;
  return live.mostRecentResetObserved === passive.mostRecentResetObserved
    ? passive.mostRecentResetAtMs > live.mostRecentResetAtMs
    : passive.mostRecentResetObserved;
}

/**
 * Backfills empty buckets of a single live Codex account series using passive rollout history
 * (`codex-passive`), while keeping every live-captured bucket authoritative.
 */
export function mergePassiveCodexBackfill(
  live: QuotaWindowSeries,
  passive: QuotaWindowSeries,
): QuotaWindowSeries {
  const passiveBars = new Map(passive.bars.map((bar) => [bar.bucketStartMs, bar]));
  const resets = [...live.resets];
  for (const reset of passive.resets) {
    const near = (other: typeof reset) =>
      Math.abs(other.detectedAtMs - reset.detectedAtMs) <= 60_000;
    if (!resets.some(near)) resets.push(reset);
  }
  const { mostRecentResetAtMs, mostRecentResetReason, mostRecentResetObserved } = hasBetterReset(
    live,
    passive,
  )
    ? passive
    : live;
  const through = [live.historyThroughMs, passive.historyThroughMs].filter((at) => at !== null);
  return {
    ...live,
    planLabel: live.planLabel ?? passive.planLabel,
    historyThroughMs: through.length > 0 ? Math.max(...through) : null,
    mostRecentResetAtMs,
    mostRecentResetReason,
    mostRecentResetObserved,
    nextResetAtMs: live.nextResetAtMs ?? passive.nextResetAtMs,
    bars: live.bars.map((bar) => mergeBar(bar, passiveBars.get(bar.bucketStartMs))),
    resets: resets.sort((a, b) => a.detectedAtMs - b.detectedAtMs),
  };
}

function isPassiveCodex({ provider, accountKey }: QuotaWindowSeries): boolean {
  const key = plain(accountKey);
  return provider === "codex" && (key === PASSIVE_CODEX || key.startsWith(`${PASSIVE_CODEX}:`));
}

const loginEmail = ({ email, displayName }: LimitAccount) =>
  email?.trim() || accountEmail(displayName);

function hasOtherCodexHistory(account: LimitAccount, all: readonly QuotaWindowSeries[]): boolean {
  const email = loginEmail(account)?.toLowerCase();
  return all.some((series) => {
    if (series.provider !== "codex") return false;
    if (isPassiveCodex(series)) return series.accountKey !== PASSIVE_CODEX;
    const owner = seriesEmail(series);
    return owner !== undefined && owner !== email;
  });
}

/**
 * Matches quota history series to each account column of a `LimitPoolWindow`.
 * Only a single known Codex login can use the default home's anonymous rollout history.
 */
export function matchWindowHistory(
  { driver, accounts }: LimitPool,
  window: LimitPoolWindow,
  all: readonly QuotaWindowSeries[],
  codexAccountCount: number | null = 1,
): readonly MatchedAccountHistory[] {
  const provider = knownProvider(driver);
  const alone = window.columns.length === 1;
  const candidates = provider
    ? all.filter((series) => belongsToWindow(series, provider, window))
    : [];
  const live = candidates.filter((series) => !isPassiveCodex(series));
  const passive =
    provider === "codex" &&
    alone &&
    accounts.length === 1 &&
    codexAccountCount === 1 &&
    !hasOtherCodexHistory(accounts[0]!, all)
      ? candidates.find(({ accountKey }) => plain(accountKey) === PASSIVE_CODEX)
      : undefined;
  return window.columns.map(({ account }, index) => {
    const own = provider && seriesOf(account, provider, alone, live);
    return {
      account,
      profileNumber: index + 1,
      series: own && passive ? mergePassiveCodexBackfill(own, passive) : (own ?? passive ?? null),
    };
  });
}

const localPart = (email = "") => /^[^@]+(?=@)/.exec(email)?.[0] ?? email;

/**
 * Concise account label for history chart selector chips.
 * Shows the email local-part (disambiguating with full email on collisions) when unmasked,
 * and falls back to `Profile N` when email masking is enabled.
 */
export function accountChipLabel(
  { account, profileNumber }: Pick<MatchedAccountHistory, "account" | "profileNumber">,
  everyone: readonly LimitAccount[],
  maskEmails: boolean,
): string {
  const numbered = `Profile ${profileNumber}`;
  if (maskEmails) return numbered;
  const email = loginEmail(account);
  if (email) {
    const own = localPart(email).toLowerCase();
    const sharing = everyone.filter((each) => localPart(loginEmail(each)).toLowerCase() === own);
    return sharing.length > 1 ? email : localPart(email);
  }
  const name = account.displayName.trim();
  return name && plain(name) !== plain(account.providerLabel) ? name : numbered;
}
