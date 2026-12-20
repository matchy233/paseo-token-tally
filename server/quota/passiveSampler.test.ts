import { describe, expect, it, vi } from "vitest";
import type { QuotaSnapshotInput } from "../../shared/contracts/quota.js";
import { providerUsageToQuotaSnapshots } from "../../shared/contracts/quotaSnapshots.js";
import { claudeLimitsToSnapshots } from "./normalize.js";
import {
  createPassiveQuotaSampler,
  PASSIVE_QUOTA_SAMPLE_INTERVAL_MS,
} from "./passiveSampler.js";
import { createQuotaHistoryService } from "./service.js";

function fakePaseo(listUsage: () => Promise<unknown>) {
  return {
    providers: {
      listUsage,
    },
  } as unknown as Parameters<ReturnType<typeof createPassiveQuotaSampler>["sample"]>[0];
}

const sampleListUsageResponse = {
  requestId: "req-1",
  fetchedAt: "2026-12-01T00:00:00.000Z", // stale batch-level timestamp
  providers: [
    {
      providerId: "claude",
      displayName: "Claude (dev@example.com)",
      status: "available" as const,
      planLabel: "Max 5x",
      windows: [
        {
          id: "weekly",
          label: "Weekly",
          usedPct: 35,
          remainingPct: 65,
          resetsAt: "2026-12-26T00:00:00.000Z",
          durationSeconds: 7 * 24 * 3600,
        },
      ],
    },
  ],
};

describe("createPassiveQuotaSampler", () => {
  it("rate-limits sampling to at least 5 minutes between runs", async () => {
    let clock = Date.parse("2026-12-20T12:00:00.000Z");
    const recorded: QuotaSnapshotInput[] = [];
    const listUsage = vi.fn().mockResolvedValue(sampleListUsageResponse);
    const sampler = createPassiveQuotaSampler({
      now: () => clock,
      recordSnapshots: (snapshots) => recorded.push(...snapshots),
    });

    expect(await sampler.sample(fakePaseo(listUsage))).toBe(1);
    expect(listUsage).toHaveBeenCalledTimes(1);
    // Uses `now()` rather than the stale batch-level `result.fetchedAt`.
    expect(recorded[0]).toMatchObject({
      provider: "claude",
      accountKey: "dev@example.com",
      windowId: "seven_day",
      capturedAtMs: clock,
      usedPct: 35,
      remainingPct: 65,
      source: "paseo",
    });

    // Too soon (4m59s later): skipped without calling listUsage.
    clock += PASSIVE_QUOTA_SAMPLE_INTERVAL_MS - 1000;
    expect(await sampler.sample(fakePaseo(listUsage))).toBe(0);
    expect(listUsage).toHaveBeenCalledTimes(1);

    // At 5m mark: samples again.
    clock += 1000;
    expect(await sampler.sample(fakePaseo(listUsage))).toBe(1);
    expect(listUsage).toHaveBeenCalledTimes(2);
    expect(recorded[1]?.capturedAtMs).toBe(clock);
  });

  it("prevents concurrent turns from double-fetching via an in-flight lock", async () => {
    let resolveUsage!: (value: unknown) => void;
    const listUsage = vi.fn(
      () =>
        new Promise((resolve) => {
          resolveUsage = resolve;
        }),
    );
    const sampler = createPassiveQuotaSampler({
      now: () => Date.parse("2026-12-20T12:00:00.000Z"),
      recordSnapshots: () => {},
    });

    const first = sampler.sample(fakePaseo(listUsage));
    const second = sampler.sample(fakePaseo(listUsage));
    expect(listUsage).toHaveBeenCalledTimes(1);

    resolveUsage(sampleListUsageResponse);
    expect(await first).toBe(1);
    expect(await second).toBe(0);
  });

  it("normalizes Claude weekly identically across server, client, and OAuth helpers without splitting SQLite series", async () => {
    const nowMs = Date.parse("2026-12-20T12:00:00.000Z");
    const service = createQuotaHistoryService({
      dbPath: ":memory:",
      now: () => nowMs,
      enablePassiveCodexScan: false,
    });
    try {
      const fromClient = providerUsageToQuotaSnapshots(
        [
          {
            providerId: "claude",
            displayName: "Claude (dev@example.com)",
            status: "available",
            fetchedAt: new Date(nowMs).toISOString(),
            windows: [{ id: "weekly", label: "Weekly", usedPct: 30, durationSeconds: 604800 }],
          },
        ],
        nowMs,
      );
      const fromOauth = claudeLimitsToSnapshots(
        [
          {
            email: "dev@example.com",
            planLabel: "Max 5x",
            fetchedAt: new Date(nowMs + 60_000).toISOString(),
            error: null,
            windows: [
              {
                id: "weekly",
                label: "Weekly",
                usedPct: 35,
                resetsAt: null,
                durationSeconds: 604800,
              },
            ],
          },
        ],
        nowMs + 60_000,
      );

      expect(fromClient[0]?.windowId).toBe("seven_day");
      expect(fromOauth[0]?.windowId).toBe("seven_day");

      const sampler = createPassiveQuotaSampler({
        now: () => nowMs + 120_000,
        recordSnapshots: (snapshots) => service.recordSnapshots(snapshots),
      });
      service.recordSnapshots(fromClient);
      service.recordSnapshots(fromOauth);
      await sampler.sample(fakePaseo(vi.fn().mockResolvedValue(sampleListUsageResponse)));

      const history = await service.getHistory({ days: 7 });
      expect(history.series).toHaveLength(1);
      expect(history.series[0]).toMatchObject({
        provider: "claude",
        accountKey: "dev@example.com",
        windowId: "seven_day",
      });
    } finally {
      service.close();
    }
  });

  it("prefers event observedAt when provided on usage reports", () => {
    const observedAt = "2026-12-20T11:45:00.000Z";
    const snapshots = providerUsageToQuotaSnapshots(
      [
        {
          providerId: "claude",
          displayName: "Claude (dev@example.com)",
          status: "available",
          observedAt,
          fetchedAt: "2026-12-20T11:00:00.000Z",
          windows: [{ id: "weekly", label: "Weekly", usedPct: 20 }],
        },
      ],
      Date.parse("2026-12-20T12:00:00.000Z"),
    );
    expect(snapshots[0]).toMatchObject({
      windowId: "seven_day",
      capturedAtMs: Date.parse(observedAt),
    });
  });

  it("fails open when listUsage rejects or SQLite persistence throws", async () => {
    let clock = Date.parse("2026-12-20T12:00:00.000Z");
    const failingListUsage = vi.fn().mockRejectedValue(new Error("daemon busy"));
    const sampler1 = createPassiveQuotaSampler({
      now: () => clock,
      recordSnapshots: () => {},
    });
    await expect(sampler1.sample(fakePaseo(failingListUsage))).resolves.toBe(0);

    // Still honors cooldown after a failure so broken hosts are not hammered every turn.
    clock += 10_000;
    await expect(sampler1.sample(fakePaseo(failingListUsage))).resolves.toBe(0);
    expect(failingListUsage).toHaveBeenCalledTimes(1);

    const sampler2 = createPassiveQuotaSampler({
      now: () => clock,
      recordSnapshots: () => {
        throw new Error("sqlite read-only");
      },
    });
    await expect(
      sampler2.sample(fakePaseo(vi.fn().mockResolvedValue(sampleListUsageResponse))),
    ).resolves.toBe(0);
  });
});
