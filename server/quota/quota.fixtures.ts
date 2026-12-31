import type { QuotaSnapshotInput, QuotaWindowSeries } from "../../shared/contracts/quota.js";

/** An instant of December 2026, like "10T15:10". */
export const at = (time: string) => Date.parse(`2026-12-${time}Z`);

/** A weekly limit with 40% used, or what `over` says. */
export function reading(over: Partial<QuotaSnapshotInput> = {}): QuotaSnapshotInput {
  const { usedPct = 40 } = over;
  return {
    provider: "codex",
    accountKey: "me@example.com",
    accountLabel: "me@example.com",
    planLabel: "Pro",
    windowId: "weekly",
    windowLabel: "Weekly",
    durationSeconds: 7 * 24 * 3600,
    capturedAtMs: at("01T12:00"),
    usedPct,
    remainingPct: 100 - usedPct,
    resetsAtMs: at("05T00:00"),
    source: "cli",
    ...over,
  };
}

/** What Codex writes to a rollout about its weekly limit, which resets an hour later. */
export const rolloutLine = (atMs: number, usedPct: number) => ({
  timestamp: new Date(atMs).toISOString(),
  type: "event_msg",
  payload: {
    type: "token_count",
    rate_limits: {
      plan_type: "pro",
      secondary: {
        used_percent: usedPct,
        window_minutes: 10_080,
        resets_at: Math.floor(atMs / 1000) + 3600,
      },
    },
  },
});

/** What was left in the buckets that have a reading. */
export const balancesOf = (series: QuotaWindowSeries | undefined) =>
  (series?.bars ?? []).flatMap(({ remainingPct }) => remainingPct ?? []);

export const reasonsOf = (series: QuotaWindowSeries | undefined) =>
  (series?.resets ?? []).map(({ reason }) => reason);
