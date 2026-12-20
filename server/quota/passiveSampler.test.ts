import { describe, expect, it, vi } from "vitest";
import type { QuotaSnapshotInput } from "../../shared/contracts/quota.js";
import { usageReportToQuotaSnapshots } from "../../shared/contracts/quotaSnapshots.js";
import { createPassiveQuotaSampler, type PassiveQuotaHost } from "./passiveSampler.js";
import { createQuotaHistoryService } from "./service.js";

function createFakeEventHost() {
  let updateHandler: ((message: unknown) => void) | null = null;
  const unsubscribe = vi.fn();
  const release = vi.fn().mockResolvedValue(undefined);
  const subscribe = vi.fn((observer: { snapshot: (s: unknown) => void; update: (m: unknown) => void }) => {
    updateHandler = observer.update;
    return unsubscribe;
  });
  const observeEvents = vi.fn(() => ({
    subscriptionId: "sub-1",
    ready: Promise.resolve({ subscriptionId: "sub-1" }),
    subscribe,
    release,
  }));
  const host = { observeEvents } as unknown as PassiveQuotaHost;
  return {
    host,
    observeEvents,
    unsubscribe,
    release,
    emit: (message: unknown) => updateHandler?.(message),
  };
}

function makeEvent(reportOverrides: Record<string, unknown> = {}) {
  return {
    type: "status",
    payload: {
      status: "usage_report_changed",
      report: {
        id: "claude:dev",
        sourceId: "claude",
        sourceLabel: "Claude Code",
        account: { label: "dev@example.com" },
        fetchedAt: "2026-12-20T12:00:00.000Z",
        report: {
          status: "available",
          planLabel: "Max 5x",
          observedAt: "2026-12-20T11:58:00.000Z",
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
        ...reportOverrides,
      },
    },
  };
}

describe("createPassiveQuotaSampler", () => {
  it("attaches lazily once, records valid events with canonical window IDs, and releases on dispose", () => {
    const fake = createFakeEventHost();
    const recorded: QuotaSnapshotInput[] = [];
    const sampler = createPassiveQuotaSampler({
      recordSnapshots: (snapshots) => recorded.push(...snapshots),
    });

    sampler.attach(fake.host);
    sampler.attach(fake.host);
    expect(fake.observeEvents).toHaveBeenCalledTimes(1);

    fake.emit(makeEvent());
    expect(recorded).toHaveLength(1);
    expect(recorded[0]).toMatchObject({
      provider: "claude",
      accountKey: "dev@example.com",
      windowId: "seven_day",
      capturedAtMs: Date.parse("2026-12-20T11:58:00.000Z"),
      source: "paseo",
    });

    sampler.dispose();
    expect(fake.unsubscribe).toHaveBeenCalledTimes(1);
    expect(fake.release).toHaveBeenCalledTimes(1);
    fake.emit(makeEvent());
    expect(recorded).toHaveLength(1);
  });

  it("rejects stale, undated, and deferred readings so cached snapshots never trigger false rebounds", async () => {
    expect(
      usageReportToQuotaSnapshots({
        sourceId: "codex",
        sourceLabel: "Codex",
        fetchedAt: "2026-12-20T12:00:00.000Z",
        refreshDeferred: { reason: "rate_limit", retryAt: "2026-12-20T12:10:00.000Z" },
        report: { status: "available", windows: [{ id: "weekly", label: "Weekly", usedPct: 20 }] },
      }),
    ).toEqual([]);

    const nowMs = Date.parse("2026-12-20T12:05:00.000Z");
    const service = createQuotaHistoryService({
      dbPath: ":memory:",
      enablePassiveCodexScan: false,
      now: () => nowMs,
    });
    const fake = createFakeEventHost();
    const sampler = createPassiveQuotaSampler({
      recordSnapshots: (snapshots) => service.recordSnapshots(snapshots),
    });
    try {
      sampler.attach(fake.host);
      // Fresh 50% arrives first, then an older cached 80% report arrives later.
      fake.emit(
        makeEvent({
          report: {
            status: "available",
            observedAt: "2026-12-20T12:00:00.000Z",
            windows: [{ id: "weekly", label: "Weekly", usedPct: 50, remainingPct: 50 }],
          },
        }),
      );
      fake.emit(
        makeEvent({
          fetchedAt: "2026-12-20T12:04:00.000Z",
          report: {
            status: "available",
            observedAt: "2026-12-20T11:00:00.000Z",
            windows: [{ id: "weekly", label: "Weekly", usedPct: 20, remainingPct: 80 }],
          },
        }),
      );
      fake.emit(makeEvent({ stale: true }));

      const history = await service.getHistory({ days: 7 });
      expect(history.series[0]?.currentRemainingPct).toBe(50);
      expect(history.series[0]?.resets).toEqual([]);
    } finally {
      sampler.dispose();
      service.close();
    }
  });

  it("fails open when observeEvents or persistence throws", () => {
    const brokenHost = {
      observeEvents: () => {
        throw new Error("unsupported");
      },
    } as unknown as PassiveQuotaHost;
    const sampler = createPassiveQuotaSampler({
      recordSnapshots: () => {
        throw new Error("disk full");
      },
    });
    expect(() => sampler.attach(brokenHost)).not.toThrow();
    sampler.dispose();
  });
});
