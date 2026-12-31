import type {
  QuotaBarPoint,
  QuotaResetEvent,
  QuotaResetReason,
  QuotaWindowSeries,
} from "../shared/contracts/quota.js";
import type { LimitAccount } from "./limits.js";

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

export const quotaReset = (
  detectedAtMs: number,
  reason: QuotaResetReason,
  beforeRemainingPct: number,
  overrides: Partial<QuotaResetEvent> = {},
): QuotaResetEvent => ({
  provider: "codex",
  accountKey: "me@example.com",
  windowId: "weekly",
  detectedAtMs,
  previousResetsAtMs: null,
  newResetsAtMs: null,
  beforeRemainingPct,
  afterRemainingPct: 100,
  reason,
  ...overrides,
});

export const quotaSeries = (overrides: Partial<QuotaWindowSeries> = {}): QuotaWindowSeries => ({
  provider: "codex",
  accountKey: "me@example.com",
  accountLabel: "me@example.com",
  planLabel: "Pro",
  windowId: "weekly",
  windowLabel: "Weekly",
  durationSeconds: 7 * 24 * 3600,
  currentRemainingPct: 80,
  historyThroughMs: Date.parse("2026-12-19T12:00:00Z"),
  mostRecentResetAtMs: null,
  mostRecentResetReason: null,
  mostRecentResetObserved: false,
  nextResetAtMs: Date.parse("2026-12-26T12:00:00Z"),
  bars: [],
  resets: [],
  ...overrides,
});

export const limitAccount = (overrides: Partial<LimitAccount> = {}): LimitAccount => ({
  key: "codex:me@example.com",
  driver: "codex",
  providerLabel: "Codex",
  displayName: "Codex (me@example.com)",
  email: "me@example.com",
  plan: undefined,
  planLabel: undefined,
  source: undefined,
  checkedAt: "2026-12-20T12:00:00Z",
  windows: [],
  ...overrides,
});
