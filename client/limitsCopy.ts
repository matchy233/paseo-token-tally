// Ported from T3 Code (MIT, Copyright (c) 2026 T3 Tools Inc.): packages/shared/src/usageLimitsCopy.ts
// and the English strings in apps/web/src/i18n/translations/en.json.
import { resetCountdown, type LimitWindow } from "./limits.js";
import { english, type Translate } from "./translations.js";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

export function formatDuration(ms: number, t: Translate = english): string {
  const remaining = Math.max(0, ms);
  const days = Math.floor(remaining / DAY);
  const hours = Math.floor((remaining % DAY) / HOUR);
  const minutes = Math.floor((remaining % HOUR) / MINUTE);
  if (days > 0) return t("limits.durationDaysHours", { days, hours });
  if (hours > 0) return t("limits.durationHoursMinutes", { hours, minutes });
  return t("limits.durationMinutes", { minutes });
}

export function formatAgo(elapsedMs: number, t: Translate = english): string {
  if (elapsedMs >= DAY) return t("limits.agoDays", { days: Math.floor(elapsedMs / DAY) });
  if (elapsedMs >= HOUR) return t("limits.agoHours", { hours: Math.floor(elapsedMs / HOUR) });
  if (elapsedMs >= MINUTE) return t("limits.agoMinutes", { minutes: Math.floor(elapsedMs / MINUTE) });
  return t("limits.justNow");
}

/** `full` reads "resets in 2h 5m", `in` reads "in 2h 5m", `refill` reads "↻ 2h 5m". */
export function formatResetsIn(
  window: Pick<LimitWindow, "resetsAt">,
  now: number,
  style: "full" | "in" | "refill" = "full",
  t: Translate = english,
): string | null {
  const countdown = resetCountdown(window, now);
  if (countdown === null) return null;
  if (countdown.kind === "now") return t("limits.resetsNow");
  if (countdown.kind === "momentarily") return t("limits.resetsMomentarily");
  const duration = formatDuration(countdown.ms, t);
  if (style === "in") return t("limits.in", { duration });
  if (style === "refill") return t("limits.refill", { duration });
  return t("limits.resetsIn", { duration });
}
