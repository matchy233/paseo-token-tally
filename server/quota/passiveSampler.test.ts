import { beforeEach, expect, it, onTestFinished, vi } from "vitest";
import type { QuotaSnapshotInput } from "../../shared/contracts/quota.js";
import { usageReportToQuotaSnapshots } from "../../shared/contracts/quotaSnapshots.js";
import {
  createPassiveQuotaSampler,
  type PassiveQuotaEventSubscription,
  type PassiveQuotaHost,
  type PassiveQuotaSamplerOptions,
} from "./passiveSampler.js";
import { createQuotaHistoryService } from "./service.js";

type Observer = Parameters<PassiveQuotaEventSubscription["subscribe"]>[0];

beforeEach(() => {
  vi.useFakeTimers();
  onTestFinished(() => void vi.useRealTimers());
});

/** A Paseo that keeps the streams it opened. Each of `failures` breaks the next one. */
function fakePaseo(...failures: ("refused" | "never ready")[]) {
  const streams: { observer?: Observer; isSubscribed: boolean; isReleased: boolean }[] = [];
  const host: PassiveQuotaHost = {
    observeEvents() {
      const stream: (typeof streams)[number] = { isSubscribed: false, isReleased: false };
      streams.push(stream);
      const failure = failures.shift();
      if (failure === "refused") throw new Error(failure);
      return {
        ready: failure ? Promise.reject(new Error(failure)) : Promise.resolve(),
        subscribe(observer) {
          Object.assign(stream, { observer, isSubscribed: true });
          return () => (stream.isSubscribed = false);
        },
        release: async () => (stream.isReleased = true),
      };
    },
  };
  /** Also on streams that are closed, where a last report may still arrive. */
  const send = (message: unknown) => {
    for (const { observer } of streams) observer?.update(message);
  };
  return { host, streams, send };
}

function startSampler(recordSnapshots?: PassiveQuotaSamplerOptions["recordSnapshots"]) {
  const recorded: QuotaSnapshotInput[] = [];
  const sampler = createPassiveQuotaSampler({
    recordSnapshots: recordSnapshots ?? ((snapshots) => recorded.push(...snapshots)),
    retryBackoffMs: 10_000,
  });
  onTestFinished(() => sampler.dispose());
  return { sampler, recorded };
}

const weekly = (remainingPct: number) => ({
  id: "weekly",
  label: "Weekly",
  usedPct: 100 - remainingPct,
  remainingPct,
  resetsAt: "2026-12-26T00:00:00.000Z",
  durationSeconds: 604_800,
});
const changed = (remainingPct: number, observedAt = "2026-12-20T11:58:00.000Z", over = {}) => ({
  type: "status",
  payload: {
    status: "usage_report_changed",
    report: {
      id: "claude:dev",
      sourceId: "claude",
      sourceLabel: "Claude Code",
      account: { label: "dev@example.com" },
      fetchedAt: "2026-12-20T12:04:00.000Z",
      report: { status: "available", observedAt, windows: [weekly(remainingPct)] },
      ...over,
    },
  },
});

it("records what Paseo reports, on one stream, until it is disposed of", () => {
  const { sampler, recorded } = startSampler();
  const { host, streams, send } = fakePaseo();
  sampler.attach(host);
  sampler.attach(host);
  send(changed(65));
  expect(recorded).toMatchObject([
    {
      provider: "claude",
      accountKey: "dev@example.com",
      windowId: "seven_day",
      capturedAtMs: Date.parse("2026-12-20T11:58:00.000Z"),
      source: "paseo",
    },
  ]);
  sampler.dispose();
  sampler.attach(host);
  send(changed(60));
  expect(recorded).toHaveLength(1);
  expect(streams).toMatchObject([{ isSubscribed: false, isReleased: true }]);
});

it("takes no reading that is stale, put off or older than the last one", async () => {
  const service = createQuotaHistoryService({
    dbPath: ":memory:",
    enablePassiveCodexScan: false,
    now: () => Date.parse("2026-12-20T12:05:00.000Z"),
  });
  onTestFinished(() => service.close());
  const { host, send } = fakePaseo();
  startSampler((snapshots) => service.recordSnapshots(snapshots)).sampler.attach(host);
  send(changed(50, "2026-12-20T12:00:00.000Z"));
  send(changed(80, "2026-12-20T11:00:00.000Z"));
  send(changed(90, "2026-12-20T12:01:00.000Z", { stale: true }));
  const { series } = await service.getHistory({ days: 7 });
  expect(series).toMatchObject([{ currentRemainingPct: 50, resets: [] }]);

  const putOff = {
    sourceId: "codex",
    sourceLabel: "Codex",
    fetchedAt: "2026-12-20T12:00:00.000Z",
    refreshDeferred: { reason: "rate_limit", retryAt: "2026-12-20T12:10:00.000Z" },
    report: { status: "available", windows: [weekly(80)] },
  } as const;
  expect(usageReportToQuotaSnapshots(putOff)).toEqual([]);
});

it("opens another stream 10 s after one was refused, never got ready or broke", async () => {
  const { sampler, recorded } = startSampler();
  const { host, streams, send } = fakePaseo("refused", "never ready");
  sampler.attach(host);
  for (const opened of [1, 2, 3]) {
    expect(streams).toHaveLength(opened);
    if (opened === 3) streams[2]!.observer!.error!(new Error("connection closed"));
    await vi.advanceTimersByTimeAsync(9_999);
    sampler.attach(host);
    expect(streams).toHaveLength(opened);
    await vi.advanceTimersByTimeAsync(1);
  }
  const closed = { isSubscribed: false, isReleased: true };
  expect(streams.slice(1)).toMatchObject([closed, closed, { isSubscribed: true }]);
  send(changed(65));
  expect(recorded).toHaveLength(1);
});

it("records nothing while it is detached, also if the stream it left breaks later", async () => {
  const { sampler, recorded } = startSampler();
  const { host, streams, send } = fakePaseo();
  sampler.attach(host);
  sampler.detach();
  streams[0]!.observer!.error!(new Error("connection closed"));
  await vi.advanceTimersByTimeAsync(20_000);
  send(changed(65));
  expect([streams.length, recorded.length]).toEqual([1, 0]);
  sampler.attach(host);
  send(changed(65));
  expect([streams.length, recorded.length]).toEqual([2, 1]);
});

it("goes on where storing a report fails or Paseo has no events", () => {
  const { sampler } = startSampler(() => {
    throw new Error("disk full");
  });
  const { host, send } = fakePaseo();
  sampler.attach({});
  sampler.attach(host);
  expect(() => send(changed(65))).not.toThrow();
});
