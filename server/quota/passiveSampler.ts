import type { PaseoApi } from "@getpaseo/client";
import type { QuotaSnapshotInput } from "../../shared/contracts/quota.js";
import { providerUsageToQuotaSnapshots } from "../../shared/contracts/quotaSnapshots.js";

export const PASSIVE_QUOTA_SAMPLE_INTERVAL_MS = 5 * 60 * 1000;

export interface PassiveQuotaSamplerOptions {
  readonly recordSnapshots: (snapshots: readonly QuotaSnapshotInput[]) => unknown;
  readonly now?: () => number;
  readonly minIntervalMs?: number;
}

export interface PassiveQuotaSampler {
  sample(paseo: Pick<PaseoApi, "providers">): Promise<number>;
}

/**
 * Passively captures host-cached quota readings on agent turns without spawning vendor CLIs
 * or running direct HTTP probes. Rate-limited with an in-flight lock and fully fail-open.
 */
export function createPassiveQuotaSampler(
  options: PassiveQuotaSamplerOptions,
): PassiveQuotaSampler {
  const now = options.now ?? Date.now;
  const minIntervalMs = Math.max(
    PASSIVE_QUOTA_SAMPLE_INTERVAL_MS,
    options.minIntervalMs ?? PASSIVE_QUOTA_SAMPLE_INTERVAL_MS,
  );
  let lastAttemptAtMs: number | null = null;
  let inFlight = false;

  return {
    async sample(paseo) {
      if (inFlight) return 0;
      const startedAtMs = now();
      if (lastAttemptAtMs !== null && startedAtMs - lastAttemptAtMs < minIntervalMs) {
        return 0;
      }
      lastAttemptAtMs = startedAtMs;
      inFlight = true;
      try {
        const result = await paseo.providers.listUsage();
        const capturedAtMs = now();
        // Do NOT pass the batch-level `result.fetchedAt` (which may be stale from cache):
        // prefer a per-reading `fetchedAt` if provided, otherwise fall back to `capturedAtMs`.
        const readings = result.providers.map((reading) => ({
          providerId: reading.providerId,
          displayName: reading.displayName,
          status: reading.status,
          planLabel: reading.planLabel,
          sourceLabel: reading.sourceLabel ?? null,
          fetchedAt: reading.fetchedAt ?? null,
          error: reading.error ?? null,
          windows: reading.windows,
        }));
        const snapshots = providerUsageToQuotaSnapshots(readings, capturedAtMs);
        if (snapshots.length === 0) return 0;
        options.recordSnapshots(snapshots);
        return snapshots.length;
      } catch {
        // Passive background sampling is strictly best-effort and must never fail agent turns.
        return 0;
      } finally {
        inFlight = false;
      }
    },
  };
}
