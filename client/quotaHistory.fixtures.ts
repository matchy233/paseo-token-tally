import type { QuotaBarPoint, QuotaResetReason } from "../shared/contracts/quota.js";

const HALF_DAY = 12 * 3_600_000;

export function bucket(
  start: string | number,
  remainingPct: number | null,
  durationMs = HALF_DAY,
  reset?: QuotaResetReason,
): QuotaBarPoint {
  const bucketStartMs = typeof start === "string" ? Date.parse(start) : start;
  return {
    bucketStartMs,
    bucketEndMs: bucketStartMs + durationMs,
    remainingPct,
    minRemainingPct: remainingPct,
    maxRemainingPct: remainingPct,
    sampleCount: remainingPct === null ? 0 : 1,
    hasReset: reset !== undefined,
    resetReasons: reset ? [reset] : [],
  };
}

export function monthlyBars(mixed: boolean, remaining: number) {
  const start = Date.parse("2026-11-20T00:00:00Z");
  const resets = new Map<number, QuotaResetReason>([[8, "scheduled"]]);
  if (mixed) {
    resets.set(28, "rebound");
    resets.set(48, "credit_redeemed");
  }
  return Array.from({ length: 60 }, (_, i) => {
    const reason = resets.get(i);
    return bucket(start + i * HALF_DAY, reason ? 100 : remaining, HALF_DAY, reason);
  });
}
