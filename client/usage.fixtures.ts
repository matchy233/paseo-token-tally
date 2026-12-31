import type { ActivityBucket } from "../shared/contracts/activity.js";
import type { UsageBucket, UsageProvider, UsageSummary } from "../shared/contracts/usage.js";

/** Test helper: one bucket whose figures derive from a cost and a token count. */
export function bucket(
  period: string,
  provider: UsageProvider,
  model: string,
  costUsd: number,
  tokens: number,
  extra: Partial<UsageBucket> = {},
): UsageBucket {
  const output = Math.round(tokens * 0.1);
  const uncached = Math.round(tokens * 0.2);
  const cacheWrite = Math.round(tokens * 0.1);
  return {
    bucket: period,
    provider,
    model,
    totals: {
      uncachedInputTokens: uncached,
      cachedInputTokens: tokens - output - uncached - cacheWrite,
      cacheCreationTokens: cacheWrite,
      outputTokens: output,
      reasoningTokens: 0,
    },
    costUsd,
    categoryCostUsd: {
      input: costUsd * 0.1,
      cacheRead: costUsd * 0.4,
      cacheWrite: costUsd * 0.3,
      output: costUsd * 0.2,
    },
    cacheSavingsUsd: costUsd * 2,
    records: 10,
    unpricedRecords: 0,
    ...extra,
  };
}

export function summary(
  buckets: readonly UsageBucket[],
  sessions: Partial<Record<UsageProvider, number>> = {},
): UsageSummary {
  return {
    readAt: "2026-11-26T17:00:00.000Z",
    resolution: buckets[0]?.bucket.includes("T") ? "hour" : "day",
    timeZone: "UTC",
    buckets: [...buckets],
    sources: (["claude", "codex", "antigravity"] as const).map((provider) => ({
      provider,
      status: "ok" as const,
      sessions: sessions[provider] ?? 0,
      scannedFiles: 1,
      message: null,
    })),
    pricing: { status: "fresh", fetchedAt: null, knownModels: 10 },
    scanDurationMs: 5,
  };
}

export const activityBucket = (
  kind: ActivityBucket["kind"],
  name: string,
  calls: number,
  overrides: Partial<ActivityBucket> = {},
): ActivityBucket => ({
  bucket: "2026-11-26",
  provider: "claude",
  project: null,
  agent: null,
  kind,
  namespace: null,
  name,
  calls,
  errors: 0,
  durationMs: 0,
  durationCount: 0,
  estInputTokens: 0,
  estOutputTokens: 0,
  ...overrides,
});
