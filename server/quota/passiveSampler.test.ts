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

  it("resumes background history after an outage without an open Limits page and honors opt-out", async () => {
    vi.useFakeTimers();
    const fake = createFakeEventHost();
    const recorded: QuotaSnapshotInput[] = [];
    const sampler = createPassiveQuotaSampler({
      recordSnapshots: (snapshots) => recorded.push(...snapshots),
      retryBackoffMs: 10_000,
    });
    try {
      fake.observeEvents.mockImplementationOnce(() => {
        throw new Error("offline");
      });
      sampler.attach(fake.host);
      await vi.advanceTimersByTimeAsync(10_000);
      fake.emit(makeEvent());
      expect(recorded).toHaveLength(1);

      sampler.detach();
      fake.emit(makeEvent());
      expect(recorded).toHaveLength(1);
      sampler.attach(fake.host);
      fake.emit(makeEvent());
      expect(recorded).toHaveLength(2);
    } finally {
      sampler.dispose();
      vi.useRealTimers();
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

  it("ignores a late disconnect from a disabled stream and settings updates after unload", async () => {
    vi.useFakeTimers();
    const recorded: QuotaSnapshotInput[] = [];
    const sampler = createPassiveQuotaSampler({
      recordSnapshots: (snapshots) => recorded.push(...snapshots),
      retryBackoffMs: 100,
    });
    const listeners = new Set<(message: unknown) => void>();
    let disconnect: ((error: unknown) => void) | undefined;
    const host: PassiveQuotaHost = {
      observeEvents: () => ({
        subscribe(observer) {
          disconnect = observer.error;
          listeners.add(observer.update);
          return () => listeners.delete(observer.update);
        },
        release: async () => {},
      }),
    };
    const publish = () => listeners.forEach((receive) => receive(makeEvent()));
    try {
      sampler.attach(host);
      publish();
      expect(recorded).toHaveLength(1);
      sampler.detach();
      disconnect?.(new Error("connection closed"));
      await vi.advanceTimersByTimeAsync(200);
      publish();
      expect(recorded).toHaveLength(1);

      sampler.attach(host);
      publish();
      expect(recorded).toHaveLength(2);
      sampler.dispose();
      sampler.attach(host);
      publish();
      expect(recorded).toHaveLength(2);
    } finally {
      sampler.dispose();
      vi.useRealTimers();
    }
  });

  it("releases failed subscriptions and retries attachment after backoff across throw, ready reject, and stream errors", async () => {
    let clock = 1_000_000;
    const recorded: QuotaSnapshotInput[] = [];
    let attempt = 0;
    let errorCb: ((err: unknown) => void) | undefined;
    let updateCb: ((msg: unknown) => void) | undefined;
    const released: number[] = [];
    const unsubscribed: number[] = [];

    const host: PassiveQuotaHost = {
      observeEvents: vi.fn(() => {
        attempt += 1;
        const id = attempt;
        if (id === 1) throw new Error("boom");
        const ready =
          id === 2 ? Promise.reject(new Error("ready failed")) : Promise.resolve({ ok: true });
        return {
          ready,
          subscribe: (observer: {
            snapshot(s: unknown): void;
            update(m: unknown): void;
            error?(e: unknown): void;
          }) => {
            updateCb = observer.update;
            errorCb = observer.error;
            return () => {
              unsubscribed.push(id);
            };
          },
          release: async () => {
            released.push(id);
          },
        };
      }),
    };

    const sampler = createPassiveQuotaSampler({
      recordSnapshots: (snapshots) => recorded.push(...snapshots),
      now: () => clock,
      retryBackoffMs: 10_000,
    });

    // Attempt 1: sync throw -> backs off for 10s.
    sampler.attach(host);
    expect(attempt).toBe(1);
    clock += 9_999;
    sampler.attach(host);
    expect(attempt).toBe(1);

    // Attempt 2: ready rejects -> releases handle 2 and backs off before retry.
    clock += 1;
    sampler.attach(host);
    expect(attempt).toBe(2);
    await Promise.resolve();
    await Promise.resolve();
    expect(released).toEqual([2]);
    expect(unsubscribed).toEqual([2]);
    clock += 9_999;
    sampler.attach(host);
    expect(attempt).toBe(2);

    // Attempt 3: stream error callback -> releases handle 3 and resets for retry.
    clock += 1;
    sampler.attach(host);
    expect(attempt).toBe(3);
    errorCb?.(new Error("socket dropped"));
    expect(released).toEqual([2, 3]);
    expect(unsubscribed).toEqual([2, 3]);

    // Attempt 4: succeeds and receives events.
    clock += 10_000;
    sampler.attach(host);
    expect(attempt).toBe(4);
    updateCb?.(makeEvent());
    expect(recorded).toHaveLength(1);
    sampler.dispose();
  });
});
