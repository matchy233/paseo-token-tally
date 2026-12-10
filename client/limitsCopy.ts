// Ported from T3 Code (MIT, Copyright (c) 2026 T3 Tools Inc.): packages/shared/src/usageLimitsCopy.ts
// and the English strings in apps/web/src/i18n/translations/en.json.
import { formatCount, formatTokenCount, formatTokens, formatUsd } from "./format.js";
import {
  resetCountdown,
  type LimitBalanceEntry,
  type LimitBalanceUnit,
  type LimitWindow,
} from "./limits.js";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const DECIMAL_NUMBER = new Intl.NumberFormat("en-US", {
  maximumFractionDigits: 2,
});

function isFiniteAmount(value: number | null | undefined): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function unitNoun(value: number, unit: Exclude<LimitBalanceUnit, "usd" | "tokens">): string {
  if (unit === "credits") return value === 1 ? "credit" : "credits";
  return Math.round(value) === 1 ? "request" : "requests";
}

function formatNumberForUnit(value: number, unit: LimitBalanceUnit): string {
  if (unit === "usd") return formatUsd(value);
  if (unit === "tokens") return formatTokens(value);
  if (unit === "credits") return DECIMAL_NUMBER.format(value);
  return formatCount(value);
}

/** Formats a single balance quantity with its unit (`usd`, `credits`, `requests`, `tokens`). */
export function formatBalanceAmount(value: number, unit: LimitBalanceUnit): string {
  if (unit === "usd") return formatUsd(value);
  if (unit === "tokens") return formatTokenCount(value);
  return `${formatNumberForUnit(value, unit)} ${unitNoun(value, unit)}`;
}

export interface FormattedBalanceSummary {
  readonly primary: string;
  readonly secondary: string | null;
  /** Ratio `used / limit` clamped to `[0, 1]` when both finite `used` and `limit > 0` exist. */
  readonly usedFraction: number | null;
}

/** Formats a structured balance as `used / limit` (with ratio) or `remaining` / `used`. */
export function formatBalanceSummary(balance: LimitBalanceEntry): FormattedBalanceSummary {
  const { unit, used, remaining, limit } = balance;
  const hasUsed = isFiniteAmount(used);
  const hasRemaining = isFiniteAmount(remaining);
  const hasPositiveLimit = isFiniteAmount(limit) && limit > 0;

  if (hasUsed && hasPositiveLimit) {
    const usedFraction = Math.max(0, Math.min(1, used / limit));
    const primary =
      unit === "usd"
        ? `${formatUsd(used)} / ${formatUsd(limit)}`
        : `${formatNumberForUnit(used, unit)} / ${formatBalanceAmount(limit, unit)}`;
    const secondary = hasRemaining ? `${formatBalanceAmount(remaining, unit)} left` : null;
    return { primary, secondary, usedFraction };
  }

  if (hasRemaining) {
    const primary = `${formatBalanceAmount(remaining, unit)} left`;
    const secondary = hasUsed ? `${formatBalanceAmount(used, unit)} used` : null;
    return { primary, secondary, usedFraction: null };
  }

  if (hasUsed) {
    return {
      primary: `${formatBalanceAmount(used, unit)} used`,
      secondary: null,
      usedFraction: null,
    };
  }

  return { primary: "—", secondary: null, usedFraction: null };
}

export function formatDuration(ms: number): string {
  const remaining = Math.max(0, ms);
  const days = Math.floor(remaining / DAY);
  const hours = Math.floor((remaining % DAY) / HOUR);
  const minutes = Math.floor((remaining % HOUR) / MINUTE);
  if (days > 0) return `${days}d ${hours}h`;
  if (hours > 0) return `${hours}h ${minutes}m`;
  return `${minutes}m`;
}

export function formatAgo(elapsedMs: number): string {
  if (elapsedMs >= DAY) return `${Math.floor(elapsedMs / DAY)}d ago`;
  if (elapsedMs >= HOUR) return `${Math.floor(elapsedMs / HOUR)}h ago`;
  if (elapsedMs >= MINUTE) return `${Math.floor(elapsedMs / MINUTE)}m ago`;
  return "just now";
}

/** `full` reads "resets in 2h 5m", `in` reads "in 2h 5m", `refill` reads "↻ 2h 5m". */
export function formatResetsIn(
  window: Pick<LimitWindow, "resetsAt">,
  now: number,
  style: "full" | "in" | "refill" = "full",
): string | null {
  const countdown = resetCountdown(window, now);
  if (countdown === null) return null;
  if (countdown.kind === "now") return "resets now";
  if (countdown.kind === "momentarily") return "Resets momentarily";
  const duration = formatDuration(countdown.ms);
  if (style === "in") return `in ${duration}`;
  if (style === "refill") return `↻ ${duration}`;
  return `resets in ${duration}`;
}

// `~` only expands outside quotes.
function shellWord(path: string): string {
  if (/^[\w./~@+=,:-]+$/.test(path)) return path;
  const home = path.startsWith("~/") ? "~/" : "";
  return `${home}'${path.slice(home.length).split("'").join("'\\''")}'`;
}

/**
 * Each machine keeps its own copy of a login's token, so an expired one says nothing about the
 * account, only that Claude Code has not run there lately.
 */
export function expiredTokenText(
  token: {
    readonly machine: string;
    readonly expiresAt: string;
    readonly configDir: string | null;
    readonly windows: boolean;
  },
  now: number,
): string {
  const { machine, expiresAt, configDir, windows } = token;
  const place = machine.trim() || "this machine";
  const where = configDir ? `${place} for ${configDir}` : place;
  const at = Date.parse(expiresAt);
  const ago = Number.isFinite(at) ? ` ${formatAgo(Math.max(0, now - at))}` : "";
  const run =
    configDir && !windows ? `CLAUDE_CONFIG_DIR=${shellWord(configDir)} claude` : "claude";
  const setting = configDir && windows ? " with CLAUDE_CONFIG_DIR set to that directory" : "";
  return `The token saved on ${where} expired${ago}; the account is not signed out. Run \`${run}\` there once${setting} to refresh it.`;
}
