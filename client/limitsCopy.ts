// Ported from T3 Code (MIT, Copyright (c) 2026 T3 Tools Inc.): packages/shared/src/usageLimitsCopy.ts
// and the English strings in apps/web/src/i18n/translations/en.json.
import { resetCountdown, type LimitWindow } from "./limits.js";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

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
