import type { PluginTheme } from "@getpaseo/plugin";
import type {
  QuotaBarPoint,
  QuotaResetEvent,
  QuotaWindowSeries,
} from "../shared/contracts/quota.js";
import type { UsageProvider } from "../shared/contracts/usage.js";
import { knownProvider, normalizeQuotaWindowId } from "../shared/contracts/quotaSnapshots.js";
import type { LimitAccount, LimitPool, LimitPoolWindow } from "./limits.js";
import { providerColors } from "./providers.js";
import { ensureChartContrast } from "./quotaChart.js";
import { accountEmail } from "./resetCredits.js";

export type QuotaHistoryDays = 1 | 7 | 30;
export type QuotaHistoryBucketKey = "5h" | QuotaHistoryDays;
export type WindowHistoryRange = "cycle" | QuotaHistoryDays;
export type WindowViewMode = "now" | "line" | "bar";

export interface HistoryRangeOption {
  readonly value: WindowHistoryRange;
  readonly label: string;
}

export interface MatchedAccountHistory {
  readonly account: LimitAccount;
  /** 1-based profile position matching the segment numbers on PoolBar. */
  readonly profileNumber: number;
  readonly series: QuotaWindowSeries | null;
}

const SHORT_WINDOW_MAX_MINS = 12 * 60;
const WEEK_SECONDS = 6 * 24 * 3600;
const MONTH_SECONDS = 28 * 24 * 3600;

const SHORT_CYCLE_OPTION: HistoryRangeOption = { value: "cycle", label: "This 5h" };
const LONG_CYCLE_OPTION: HistoryRangeOption = { value: "cycle", label: "This week" };

const SHORT_RANGE_OPTIONS: readonly HistoryRangeOption[] = [
  { value: 1, label: "24h" },
  { value: 7, label: "7d" },
];

const LONG_RANGE_OPTIONS: readonly HistoryRangeOption[] = [
  { value: 7, label: "7d" },
  { value: 30, label: "30d" },
];

/** Multi-account overlay fallback hues that stay distinct alongside provider brand colors. */
const EXTRA_ACCOUNT_HUES = [
  "#0D9488", // teal
  "#2563EB", // blue
  "#D97706", // amber
  "#E11D48", // rose
  "#059669", // emerald
  "#7C3AED", // violet
] as const;

export function isShortLimitWindow(window: LimitPoolWindow): boolean {
  if (window.kind === "session") return true;
  const firstMins = window.members[0]?.window.windowDurationMins;
  if (firstMins !== undefined && firstMins > 0 && firstMins <= SHORT_WINDOW_MAX_MINS) return true;
  const id = window.id.toLowerCase();
  return id === "five_hour" || id.endsWith("-5h") || id === "session";
}

export function windowHistoryRangeOptions(
  window: LimitPoolWindow,
  includeCycle: boolean = false,
): readonly HistoryRangeOption[] {
  const short = isShortLimitWindow(window);
  const base = short ? SHORT_RANGE_OPTIONS : LONG_RANGE_OPTIONS;
  return includeCycle ? [short ? SHORT_CYCLE_OPTION : LONG_CYCLE_OPTION, ...base] : base;
}

export function defaultWindowHistoryDays(window: LimitPoolWindow): QuotaHistoryDays {
  return isShortLimitWindow(window) ? 1 : 7;
}

export function defaultWindowHistoryRange(
  window: LimitPoolWindow,
  hasActiveCycle: boolean,
): WindowHistoryRange {
  return hasActiveCycle ? "cycle" : defaultWindowHistoryDays(window);
}

/** Maps a UI range selection to the backend history query bucket key (`"5h"` for 10m 5h buckets). */
export function historyQueryKeyForRange(
  window: LimitPoolWindow,
  range: WindowHistoryRange,
): QuotaHistoryBucketKey {
  if (range !== "cycle") return range;
  return isShortLimitWindow(window) ? "5h" : 7;
}

/** Returns contrast-checked harmonious line colors for 1..N accounts in a window card. */
export function accountLineColors(
  provider: UsageProvider | null,
  count: number,
  theme: PluginTheme,
): readonly string[] {
  if (count <= 0) return [];
  const primaryRaw = provider ? providerColors(theme)[provider] : theme.colors.foreground;
  const primary = ensureChartContrast(primaryRaw, theme.colors.surface0, theme.colors.foreground);
  if (count === 1) return [primary];

  const extras = EXTRA_ACCOUNT_HUES.filter(
    (hex) => hex.toLowerCase() !== primaryRaw.toLowerCase(),
  );
  const colors: string[] = [primary];
  for (let i = 1; i < count; i += 1) {
    const raw = extras[(i - 1) % extras.length]!;
    colors.push(ensureChartContrast(raw, theme.colors.surface0, theme.colors.foreground));
  }
  return colors;
}

function isCodexScopedSeries(series: QuotaWindowSeries): boolean {
  return series.windowId.includes(":") || series.windowLabel.includes(" · ");
}

const SESSION_WINDOW_IDS = new Set(["five_hour", "session", "primary"]);
const WEEKLY_WINDOW_IDS = new Set(["weekly", "seven_day", "secondary"]);

function seriesKindFromDuration(durationSeconds: number | null): "session" | "weekly" | "monthly" | "other" {
  if (durationSeconds === null || durationSeconds <= 0) return "other";
  if (durationSeconds >= MONTH_SECONDS) return "monthly";
  if (durationSeconds >= WEEK_SECONDS) return "weekly";
  if (durationSeconds <= SHORT_WINDOW_MAX_MINS * 60) return "session";
  return "other";
}

function seriesKindFromMetadata(series: QuotaWindowSeries): "session" | "weekly" | "monthly" | "other" {
  const id = series.windowId.toLowerCase();
  if (SESSION_WINDOW_IDS.has(id) || id.endsWith("-5h")) return "session";
  if (WEEKLY_WINDOW_IDS.has(id) || id.endsWith("-weekly")) return "weekly";
  if (id === "monthly" || id.endsWith("-monthly")) return "monthly";
  return seriesKindFromDuration(series.durationSeconds);
}

function seriesMatchesWindow(
  provider: UsageProvider,
  window: LimitPoolWindow,
  series: QuotaWindowSeries,
): boolean {
  if (series.provider !== provider) return false;
  if (provider === "codex") {
    if (isCodexScopedSeries(series)) return false;
    const memberIds = new Set(window.members.map((m) => m.window.id.toLowerCase()));
    if (memberIds.has(series.windowId.toLowerCase())) return true;
    return seriesKindFromMetadata(series) === window.kind;
  }
  const targetId = normalizeQuotaWindowId(provider, window.id).toLowerCase();
  const seriesId = normalizeQuotaWindowId(provider, series.windowId).toLowerCase();
  if (seriesId === targetId) return true;
  return window.members.some(
    (member) =>
      normalizeQuotaWindowId(provider, member.window.id).toLowerCase() === seriesId,
  );
}

function seriesEmail(series: QuotaWindowSeries): string | undefined {
  const key = series.accountKey.trim().toLowerCase();
  if (key.includes("@")) return key;
  const fromLabel = accountEmail(series.accountLabel);
  if (fromLabel) return fromLabel.toLowerCase();
  const label = series.accountLabel.trim().toLowerCase();
  return label.includes("@") ? label : undefined;
}

function matchSeriesForAccount(
  provider: UsageProvider,
  account: LimitAccount,
  singleAccount: boolean,
  candidates: readonly QuotaWindowSeries[],
): QuotaWindowSeries | null {
  const email = account.email?.trim().toLowerCase();
  if (email) {
    const byEmail = candidates.find(
      (s) => s.accountKey.trim().toLowerCase() === email || seriesEmail(s) === email,
    );
    if (byEmail) return byEmail;
  }

  const displayKey = account.displayName.trim().toLowerCase();
  const accountKey = account.key.trim().toLowerCase();
  const byName = candidates.find((s) => {
    const k = s.accountKey.trim().toLowerCase();
    return k === displayKey || k === accountKey;
  });
  if (byName) return byName;

  if (singleAccount) {
    const genericKeys = new Set([provider, `${provider}-local`, "default"]);
    const byGeneric = candidates.find((s) =>
      genericKeys.has(s.accountKey.trim().toLowerCase()),
    );
    if (byGeneric) return byGeneric;
  }

  return null;
}

function mergeResetEvents(
  primary: readonly QuotaResetEvent[],
  fallback: readonly QuotaResetEvent[],
): QuotaResetEvent[] {
  const merged = [...primary];
  for (const event of fallback) {
    const duplicate = merged.some(
      (existing) => Math.abs(existing.detectedAtMs - event.detectedAtMs) <= 60_000,
    );
    if (!duplicate) merged.push(event);
  }
  return merged.sort((a, b) => a.detectedAtMs - b.detectedAtMs);
}

function mergeBar(primary: QuotaBarPoint, fallback: QuotaBarPoint | undefined): QuotaBarPoint {
  if (!fallback) return primary;
  if (primary.remainingPct !== null) {
    if (!fallback.hasReset) return primary;
    const reasons = new Set([...primary.resetReasons, ...fallback.resetReasons]);
    return { ...primary, hasReset: true, resetReasons: [...reasons] };
  }
  return fallback;
}

function shouldPreferPassiveReset(live: QuotaWindowSeries, passive: QuotaWindowSeries): boolean {
  if (passive.mostRecentResetAtMs === null) return false;
  if (live.mostRecentResetAtMs === null) return true;
  if (live.mostRecentResetObserved !== passive.mostRecentResetObserved) {
    return passive.mostRecentResetObserved;
  }
  return passive.mostRecentResetAtMs > live.mostRecentResetAtMs;
}

/**
 * Backfills empty buckets of a single live Codex account series using passive rollout history
 * (`codex-passive`), while keeping every live-captured bucket authoritative.
 */
export function mergePassiveCodexBackfill(
  live: QuotaWindowSeries,
  passive: QuotaWindowSeries,
): QuotaWindowSeries {
  const passiveByStart = new Map(passive.bars.map((bar) => [bar.bucketStartMs, bar]));
  const bars = live.bars.map((bar) => mergeBar(bar, passiveByStart.get(bar.bucketStartMs)));
  const resets = mergeResetEvents(live.resets, passive.resets);
  const resetSource = shouldPreferPassiveReset(live, passive) ? passive : live;

  const historyThroughMs =
    live.historyThroughMs !== null && passive.historyThroughMs !== null
      ? Math.max(live.historyThroughMs, passive.historyThroughMs)
      : (live.historyThroughMs ?? passive.historyThroughMs);

  return {
    ...live,
    planLabel: live.planLabel ?? passive.planLabel,
    historyThroughMs,
    mostRecentResetAtMs: resetSource.mostRecentResetAtMs,
    mostRecentResetReason: resetSource.mostRecentResetReason,
    mostRecentResetObserved: resetSource.mostRecentResetObserved,
    nextResetAtMs: live.nextResetAtMs ?? passive.nextResetAtMs,
    bars,
    resets,
  };
}

/**
 * Matches quota history series to each account column of a `LimitPoolWindow`.
 * For single-account Codex cards, transparently backfills empty buckets from `codex-passive`.
 */
export function matchWindowHistory(
  pool: LimitPool,
  window: LimitPoolWindow,
  allSeries: readonly QuotaWindowSeries[],
): readonly MatchedAccountHistory[] {
  const provider = knownProvider(pool.driver);
  if (!provider) {
    return window.columns.map((column, idx) => ({
      account: column.account,
      profileNumber: idx + 1,
      series: null,
    }));
  }

  const windowCandidates = allSeries.filter((s) => seriesMatchesWindow(provider, window, s));
  const passiveCodex =
    provider === "codex"
      ? (windowCandidates.find((s) => s.accountKey.trim().toLowerCase() === "codex-passive") ??
        null)
      : null;
  const liveCandidates = windowCandidates.filter(
    (s) => s.accountKey.trim().toLowerCase() !== "codex-passive",
  );
  const singleAccount = window.columns.length === 1;

  return window.columns.map((column, idx) => {
    const matched = matchSeriesForAccount(provider, column.account, singleAccount, liveCandidates);
    let series = matched;
    if (singleAccount && passiveCodex) {
      series = matched ? mergePassiveCodexBackfill(matched, passiveCodex) : passiveCodex;
    }
    return {
      account: column.account,
      profileNumber: idx + 1,
      series,
    };
  });
}

function emailLocalPart(email: string): string {
  const at = email.indexOf("@");
  return at > 0 ? email.slice(0, at) : email;
}

function accountEffectiveEmail(account: LimitAccount): string | undefined {
  const direct = account.email?.trim();
  if (direct) return direct;
  return accountEmail(account.displayName);
}

/**
 * Concise account label for history chart selector chips.
 * Shows the email local-part (disambiguating with full email on collisions) when unmasked,
 * and falls back to `Profile N` when email masking is enabled.
 */
export function accountChipLabel(
  entry: Pick<MatchedAccountHistory, "account" | "profileNumber">,
  allAccounts: readonly LimitAccount[],
  maskEmails: boolean,
): string {
  if (maskEmails) return `Profile ${entry.profileNumber}`;
  const email = accountEffectiveEmail(entry.account);
  if (email) {
    const local = emailLocalPart(email);
    const lowerLocal = local.toLowerCase();
    const duplicateLocal =
      allAccounts.filter((item) => {
        const other = accountEffectiveEmail(item);
        return other ? emailLocalPart(other).toLowerCase() === lowerLocal : false;
      }).length > 1;
    return duplicateLocal ? email : local;
  }
  const name = entry.account.displayName.trim();
  const provider = entry.account.providerLabel.trim();
  if (name && name.toLowerCase() !== provider.toLowerCase()) return name;
  return `Profile ${entry.profileNumber}`;
}
