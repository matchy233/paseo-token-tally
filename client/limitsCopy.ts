// Ported from T3 Code (MIT, Copyright (c) 2026 T3 Tools Inc.): packages/shared/src/usageLimitsCopy.ts
// and the English strings in apps/web/src/i18n/translations/en.json.
import { formatCount, formatTokenCount, formatTokens, formatUsd } from "./format.js";
import { type LimitBalanceEntry, parseTime } from "./limits.js";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const DECIMAL = new Intl.NumberFormat("en-US", { maximumFractionDigits: 2 });

/** An amount, with the unit it is counted in or without it. */
function amountText(value: number, unit: LimitBalanceEntry["unit"], withUnit = true): string {
  if (unit === "usd") return formatUsd(value);
  if (unit === "tokens") return withUnit ? formatTokenCount(value) : formatTokens(value);
  const whole = unit === "requests";
  const text = whole ? formatCount(value) : DECIMAL.format(value);
  const one = (whole ? Math.round(value) : value) === 1;
  return withUnit ? `${text} ${one ? unit.slice(0, -1) : unit}` : text;
}

/** A balance as `used / limit` with its ratio, else as what remains or was used. */
export function formatBalanceSummary({ unit, used, remaining, limit }: LimitBalanceEntry): {
  readonly primary: string;
  readonly secondary: string | null;
  /** `used / limit` within `[0, 1]`, when there is a limit. */
  readonly usedFraction: number | null;
} {
  const left = remaining === null ? null : `${amountText(remaining, unit)} left`;
  if (used !== null && limit !== null && limit > 0) {
    return {
      primary: `${amountText(used, unit, false)} / ${amountText(limit, unit)}`,
      secondary: left,
      usedFraction: Math.max(0, Math.min(1, used / limit)),
    };
  }
  const spent = used === null ? null : `${amountText(used, unit)} used`;
  return { primary: left ?? spent ?? "—", secondary: left && spent, usedFraction: null };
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

const RESET_PREFIX = { full: "resets in", in: "in", refill: "↻" } as const;

/** `full` reads "resets in 2h 5m", `in` reads "in 2h 5m", `refill` reads "↻ 2h 5m". */
export function formatResetsIn(
  resetsAt: string | null | undefined,
  now: number,
  style: keyof typeof RESET_PREFIX = "full",
): string | null {
  const at = parseTime(resetsAt);
  if (at === null) return null;
  if (at <= now) return "resets now";
  if (at - now < MINUTE) return "Resets momentarily";
  return `${RESET_PREFIX[style]} ${formatDuration(at - now)}`;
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
  const at = parseTime(expiresAt);
  const ago = at === null ? "" : ` ${formatAgo(now - at)}`;
  const run = configDir && !windows ? `CLAUDE_CONFIG_DIR=${shellWord(configDir)} claude` : "claude";
  const setting = configDir && windows ? " with CLAUDE_CONFIG_DIR set to that directory" : "";
  return `The token saved on ${where} expired${ago}; the account is not signed out. Run \`${run}\` there once${setting} to refresh it.`;
}
