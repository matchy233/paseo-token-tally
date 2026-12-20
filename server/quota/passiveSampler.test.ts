import { describe, expect, it, vi } from "vitest";
import type { QuotaSnapshotInput } from "../../shared/contracts/quota.js";
import {
  parseUsageReportChangedEvent,
  providerUsageToQuotaSnapshots,
  usageReportToQuotaSnapshots,
} from "../../shared/contracts/quotaSnapshots.js";
import { claudeLimitsToSnapshots } from "./normalize.js";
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
    subscribe,
    unsubscribe,
    release,
    emit(message: unknown) {
      updateHandler?.(message);
    },
  };
}

function makeUsageReportChangedEvent(reportOverrides: Record<string, unknown> = {}) {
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
  it("attaches lazily once to status.usage_report_changed and releases on dispose", () => {
    const fake = createFakeEventHost();
    const recorded: QuotaSnapshotInput[] = [];
    const sampler = createPassiveQuotaSampler({
      recordSnapshots: (snapshots) => recorded.push(...snapshots),
    });

    sampler.attach(fake.host);
    sampler.attach(fake.host);
    sampler.attach(fake.host);

    expect(fake.observeEvents).toHaveBeenCalledTimes(1);
    expect(fake.observeEvents).toHaveBeenCalledWith(["status.usage_report_changed"]);
    expect(fake.subscribe).toHaveBeenCalledTimes(1);

    fake.emit(makeUsageReportChangedEvent());
    expect(recorded).toHaveLength(1);
    expect(recorded[0]).toMatchObject({
      provider: "claude",
      accountKey: "dev@example.com",
      windowId: "seven_day",
      capturedAtMs: Date.parse("2026-12-20T11:58:00.000Z"),
      usedPct: 35,
      remainingPct: 65,
      source: "paseo",
    });

    sampler.dispose();
    expect(fake.unsubscribe).toHaveBeenCalledTimes(1);
    expect(fake.release).toHaveBeenCalledTimes(1);

    // Disposed sampler must ignore late events and refuse re-attachment.
    fake.emit(makeUsageReportChangedEvent());
    expect(recorded).toHaveLength(1);
    sampler.attach(fake.host);
    expect(fake.observeEvents).toHaveBeenCalledTimes(1);
  });

  it("uses observedAt, then successfulAt, then fetchedAt without synthesizing Date.now()", () => {
    const observedAt = "2026-12-20T11:55:00.000Z";
    const successfulAt = "2026-12-20T11:56:00.000Z";
    const fetchedAt = "2026-12-20T11:57:00.000Z";

    expect(
      usageReportToQuotaSnapshots({
        sourceId: "codex",
        sourceLabel: "Codex",
        fetchedAt,
        successfulAt,
        report: {
          status: "available",
          observedAt,
          windows: [{ id: "weekly", label: "Weekly", usedPct: 20 }],
        },
      })[0]?.capturedAtMs,
    ).toBe(Date.parse(observedAt));

    expect(
      usageReportToQuotaSnapshots({
        sourceId: "codex",
        sourceLabel: "Codex",
        fetchedAt,
        successfulAt,
        report: {
          status: "available",
          windows: [{ id: "weekly", label: "Weekly", usedPct: 20 }],
        },
      })[0]?.capturedAtMs,
    ).toBe(Date.parse(successfulAt));

    expect(
      usageReportToQuotaSnapshots({
        sourceId: "codex",
        sourceLabel: "Codex",
        fetchedAt,
        report: {
          status: "available",
          windows: [{ id: "weekly", label: "Weekly", usedPct: 20 }],
        },
      })[0]?.capturedAtMs,
    ).toBe(Date.parse(fetchedAt));

    // Missing all trustworthy timestamps -> skipped entirely.
    expect(
      usageReportToQuotaSnapshots({
        sourceId: "codex",
        sourceLabel: "Codex",
        report: {
          status: "available",
          windows: [{ id: "weekly", label: "Weekly", usedPct: 20 }],
        },
      }),
    ).toEqual([]);

    // Deferred refresh without observedAt or successfulAt must NOT fall back to attempt fetchedAt.
    expect(
      usageReportToQuotaSnapshots({
        sourceId: "codex",
        sourceLabel: "Codex",
        fetchedAt,
        refreshDeferred: { reason: "rate_limit", retryAt: "2026-12-20T12:10:00.000Z" },
        report: {
          status: "available",
          windows: [{ id: "weekly", label: "Weekly", usedPct: 20 }],
        },
      }),
    ).toEqual([]);
  });

  it("skips stale, unavailable, error, unknown-provider, and malformed events", () => {
    const fake = createFakeEventHost();
    const recorded: QuotaSnapshotInput[] = [];
    const sampler = createPassiveQuotaSampler({
      recordSnapshots: (snapshots) => recorded.push(...snapshots),
    });
    sampler.attach(fake.host);

    // Explicitly stale
    fake.emit(makeUsageReportChangedEvent({ stale: true }));
    // Non-available report
    fake.emit(
      makeUsageReportChangedEvent({
        report: { status: "error", error: "timeout" },
      }),
    );
    // Unknown provider
    fake.emit(makeUsageReportChangedEvent({ sourceId: "unknown-vendor" }));
    // Missing timestamps
    fake.emit(
      makeUsageReportChangedEvent({
        fetchedAt: undefined,
        successfulAt: undefined,
        report: {
          status: "available",
          windows: [{ id: "weekly", label: "Weekly", usedPct: 10 }],
        },
      }),
    );
    // Unrelated status event
    fake.emit({ type: "status", payload: { status: "plugin_catalog_changed" } });
    // Malformed payload
    fake.emit(null);

    expect(recorded).toEqual([]);
    expect(parseUsageReportChangedEvent({ type: "other" })).toEqual([]);
  });

  it("prevents false rebound resets when an older cached 80% report arrives after a fresh 50% reading", async () => {
    const nowMs = Date.parse("2026-12-20T12:05:00.000Z");
    const service = createQuotaHistoryService({
      dbPath: ":memory:",
      now: () => nowMs,
      enablePassiveCodexScan: false,
    });
    const fake = createFakeEventHost();
    const sampler = createPassiveQuotaSampler({
      recordSnapshots: (snapshots) => service.recordSnapshots(snapshots),
    });
    try {
      sampler.attach(fake.host);

      // Fresh reading arrives first: 50% remaining at 12:00.
      fake.emit(
        makeUsageReportChangedEvent({
          fetchedAt: "2026-12-20T12:00:00.000Z",
          report: {
            status: "available",
            planLabel: "Max 5x",
            observedAt: "2026-12-20T12:00:00.000Z",
            windows: [{ id: "weekly", label: "Weekly", usedPct: 50, remainingPct: 50 }],
          },
        }),
      );

      // Older cached 80% remaining reading arrives later:
      // 1) Stale flag set -> ignored
      fake.emit(
        makeUsageReportChangedEvent({
          stale: true,
          fetchedAt: "2026-12-20T12:01:00.000Z",
          report: {
            status: "available",
            planLabel: "Max 5x",
            windows: [{ id: "weekly", label: "Weekly", usedPct: 20, remainingPct: 80 }],
          },
        }),
      );
      // 2) Missing timestamp -> ignored
      fake.emit(
        makeUsageReportChangedEvent({
          fetchedAt: undefined,
          successfulAt: undefined,
          report: {
            status: "available",
            planLabel: "Max 5x",
            windows: [{ id: "weekly", label: "Weekly", usedPct: 20, remainingPct: 80 }],
          },
        }),
      );
      // 3) True earlier timestamp (11:00) -> ordered BEFORE 12:00, so drawdown is 80% -> 50%, NO rebound!
      fake.emit(
        makeUsageReportChangedEvent({
          fetchedAt: "2026-12-20T12:02:00.000Z",
          successfulAt: "2026-12-20T11:00:00.000Z",
          report: {
            status: "available",
            planLabel: "Max 5x",
            windows: [{ id: "weekly", label: "Weekly", usedPct: 20, remainingPct: 80 }],
          },
        }),
      );

      const history = await service.getHistory({ days: 7 });
      expect(history.series).toHaveLength(1);
      const series = history.series[0]!;
      expect(series.currentRemainingPct).toBe(50);
      expect(series.resets).toHaveLength(0);
    } finally {
      sampler.dispose();
      service.close();
    }
  });

  it("normalizes Claude weekly identically across event, client, and OAuth helpers without splitting SQLite series", async () => {
    const nowMs = Date.parse("2026-12-20T12:00:00.000Z");
    const service = createQuotaHistoryService({
      dbPath: ":memory:",
      now: () => nowMs,
      enablePassiveCodexScan: false,
    });
    const fake = createFakeEventHost();
    const sampler = createPassiveQuotaSampler({
      recordSnapshots: (snapshots) => service.recordSnapshots(snapshots),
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

      sampler.attach(fake.host);
      service.recordSnapshots(fromClient);
      service.recordSnapshots(fromOauth);
      fake.emit(makeUsageReportChangedEvent());

      const history = await service.getHistory({ days: 7 });
      expect(history.series).toHaveLength(1);
      expect(history.series[0]).toMatchObject({
        provider: "claude",
        accountKey: "dev@example.com",
        windowId: "seven_day",
      });
    } finally {
      sampler.dispose();
      service.close();
    }
  });

  it("fails open when observeEvents is missing, throws, rejects ready, or persistence throws", () => {
    const samplerNoApi = createPassiveQuotaSampler({ recordSnapshots: () => {} });
    expect(() => samplerNoApi.attach(undefined)).not.toThrow();
    expect(() => samplerNoApi.attach({})).not.toThrow();
    expect(() => samplerNoApi.dispose()).not.toThrow();

    const throwingHost = {
      observeEvents: vi.fn(() => {
        throw new Error("events unsupported");
      }),
    } as unknown as PassiveQuotaHost;
    const samplerThrow = createPassiveQuotaSampler({ recordSnapshots: () => {} });
    expect(() => samplerThrow.attach(throwingHost)).not.toThrow();
    expect(() => samplerThrow.attach(throwingHost)).not.toThrow();
    expect(throwingHost.observeEvents).toHaveBeenCalledTimes(1);

    const rejectingReadyHost = {
      observeEvents: vi.fn(() => ({
        subscriptionId: null,
        ready: Promise.reject(new Error("unknown event")),
        subscribe: vi.fn(() => () => {}),
        release: vi.fn().mockRejectedValue(new Error("release failed")),
      })),
    } as unknown as PassiveQuotaHost;
    const samplerReject = createPassiveQuotaSampler({ recordSnapshots: () => {} });
    expect(() => samplerReject.attach(rejectingReadyHost)).not.toThrow();
    expect(() => samplerReject.dispose()).not.toThrow();

    const fake = createFakeEventHost();
    const samplerPersistError = createPassiveQuotaSampler({
      recordSnapshots: () => {
        throw new Error("sqlite read-only");
      },
    });
    samplerPersistError.attach(fake.host);
    expect(() => fake.emit(makeUsageReportChangedEvent())).not.toThrow();
  });
});
