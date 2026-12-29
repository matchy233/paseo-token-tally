import * as NodeFS from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";

import { QuotaHistoryOutput, type QuotaSnapshotInput } from "../../shared/contracts/quota.js";
import { parseCodexRateLimits } from "../resetCredits/codex.js";
import {
  parseCodexRolloutRateLimitLine,
  scanCodexRolloutRateLimits,
  scanCodexRolloutRateLimitsWithFingerprints,
} from "./codexRolloutQuota.js";
import { QuotaHistoryStore } from "./historyStore.js";
import { claudeLimitsToSnapshots, parseCodexRateLimitsPayload } from "./normalize.js";
import { createQuotaHistoryService } from "./service.js";

function snap(overrides: Partial<QuotaSnapshotInput> = {}): QuotaSnapshotInput {
  return {
    provider: "codex",
    accountKey: "me@example.com",
    accountLabel: "me@example.com",
    planLabel: "Pro",
    windowId: "weekly",
    windowLabel: "Weekly",
    durationSeconds: 7 * 24 * 3600,
    capturedAtMs: Date.parse("2026-12-01T12:00:00Z"),
    usedPct: 40,
    remainingPct: 60,
    resetsAtMs: Date.parse("2026-12-05T00:00:00Z"),
    source: "cli",
    ...overrides,
  };
}

describe("QuotaHistoryStore & service", () => {
  it("stops linking default history when a Managed login is added between rollout scans", async () => {
    const home = await NodeFS.mkdtemp(NodePath.join(NodeOS.tmpdir(), "quota-new-home-"));
    const nowMs = Date.parse("2026-12-02T13:00:00Z");
    const atMs = nowMs - 60_000;
    const providers: Record<string, unknown> = {};
    const service = createQuotaHistoryService({
      dbPath: ":memory:",
      home,
      environment: {},
      now: () => nowMs,
      paseo: {
        config: { get: async () => ({ config: { providers } }) },
        providers: {
          snapshot: async () => ({
            entries: [{ provider: "work", instanceSettings: { managedDirPath: NodePath.join(home, "work") } }],
          }),
        },
      },
    });
    try {
      const local = { accountKey: "codex-passive", source: "passive" as const };
      service.recordSnapshots([
        snap({ ...local, capturedAtMs: atMs - 90_000 }),
        snap({ ...local, capturedAtMs: atMs, usedPct: 0, remainingPct: 100 }),
      ]);
      await service.warmPassiveScan(30);
      expect((await service.getHistory()).codexAccountCount).toBe(1);
      providers.work = { extends: "codex", instanceSettings: { codexHome: { mode: "managed" } } };
      expect((await service.getHistory()).codexAccountCount).toBe(2);
      service.recordCreditRedemption({ provider: "codex", accountKey: "work@example.com", atMs });
      expect((await service.getHistory()).series[0]?.resets[0]?.reason).toBe("rebound");
    } finally {
      service.close();
      await NodeFS.rm(home, { recursive: true, force: true });
    }
  });

  it.each(["disabled", "unreadable", "single"])(
    "only associates an anonymous rollover with a redemption after confirming one home (%s)",
    async (discovery) => {
      const home = await NodeFS.mkdtemp(NodePath.join(NodeOS.tmpdir(), "quota-owner-"));
      const nowMs = Date.parse("2026-12-02T13:00:00Z");
      const atMs = nowMs - 60_000;
      const service = createQuotaHistoryService({
        dbPath: ":memory:",
        home,
        environment: {},
        now: () => nowMs,
        enablePassiveCodexScan: discovery !== "disabled",
        paseo: { config: { get: async () => {
          if (discovery === "unreadable") throw new Error("no config");
          return { config: {} };
        } } },
      });
      try {
        const local = { accountKey: "codex-passive", source: "passive" as const };
        service.recordSnapshots([
          snap({ ...local, capturedAtMs: atMs - 90_000 }),
          snap({ ...local, capturedAtMs: atMs, usedPct: 0, remainingPct: 100 }),
        ]);
        await service.warmPassiveScan(30);
        service.recordCreditRedemption({ provider: "codex", accountKey: "me@example.com", atMs });
        const answer = QuotaHistoryOutput.parse(await service.getHistory());
        expect(answer.codexAccountCount).toBe(discovery === "single" ? 1 : null);
        expect(answer.series[0]?.resets[0]?.reason).toBe(
          discovery === "single" ? "credit_redeemed" : "rebound",
        );
      } finally {
        service.close();
        await NodeFS.rm(home, { recursive: true, force: true });
      }
    },
  );

  it.each(["codex-passive:abcd", "other@example.com"])(
    "keeps an unrelated redemption out of default rollout history when %s is present",
    (secondAccount) => {
      const store = new QuotaHistoryStore(":memory:");
      try {
        const nowMs = Date.parse("2026-12-02T13:00:00Z");
        const atMs = nowMs - 60_000;
        const defaultHome = { accountKey: "codex-passive", source: "passive" as const };
        store.recordSnapshots([
          snap({ ...defaultHome, capturedAtMs: atMs - 90_000 }),
          snap({ ...defaultHome, capturedAtMs: atMs, usedPct: 0, remainingPct: 100 }),
          snap({ accountKey: secondAccount, capturedAtMs: atMs }),
        ]);
        store.recordCreditRedemption({ provider: "codex", accountKey: "me@example.com", atMs });
        const local = store.queryHistory({ nowMs }).series.find((s) => s.accountKey === "codex-passive");
        expect(local?.resets[0]?.reason).toBe("rebound");
      } finally {
        store.close();
      }
    },
  );

  it("produces identical history and preserves same-minute credit resets regardless of out-of-order arrival", () => {
    const t05 = Date.parse("2026-12-10T15:10:05Z");
    const t15 = Date.parse("2026-12-10T15:10:15Z");
    const tCredit = Date.parse("2026-12-10T15:10:20Z");
    const t30 = Date.parse("2026-12-10T15:10:30Z");
    const nowMs = Date.parse("2026-12-10T16:00:00Z");

    const s05 = snap({ capturedAtMs: t05, usedPct: 0, remainingPct: 100, resetsAtMs: null });
    const s15 = snap({ capturedAtMs: t15, usedPct: 96, remainingPct: 4, resetsAtMs: null });
    const s30 = snap({ capturedAtMs: t30, usedPct: 0, remainingPct: 100, resetsAtMs: null });

    const runOrder = (order: readonly QuotaSnapshotInput[]) => {
      const store = new QuotaHistoryStore(":memory:");
      try {
        store.recordCreditRedemption({ provider: "codex", accountKey: "me@example.com", atMs: tCredit });
        for (const item of order) store.recordSnapshots([item]);
        return store.queryHistory({ nowMs, days: 7 }).series[0]!;
      } finally {
        store.close();
      }
    };

    const inOrder = runOrder([s05, s15, s30]);
    const outOfOrder = runOrder([s05, s30, s15]);
    expect(inOrder.currentRemainingPct).toBe(100);
    expect(outOfOrder.currentRemainingPct).toBe(100);
    expect(outOfOrder.resets).toEqual(inOrder.resets);
    expect(outOfOrder.resets).toHaveLength(1);
    expect(outOfOrder.resets[0]?.reason).toBe("credit_redeemed");
  });

  it("keeps passive Codex rollout history separate from email-less live CLI readings", async () => {
    const store = new QuotaHistoryStore(":memory:");
    const home = await NodeFS.mkdtemp(NodePath.join(NodeOS.tmpdir(), "token-tally-codex-rl-"));
    try {
      const t1 = Date.parse("2026-12-10T10:00:00Z");
      const t2 = Date.parse("2026-12-10T10:05:00Z");
      const passiveLine = JSON.stringify({
        timestamp: new Date(t1).toISOString(),
        type: "event_msg",
        payload: {
          type: "token_count",
          rate_limits: {
            plan_type: "pro",
            secondary: { used_percent: 90, window_minutes: 10080, resets_at: Math.floor(t1 / 1000) + 3600 },
          },
        },
      });
      const sessionsDir = NodePath.join(home, ".codex", "sessions", "2026", "12", "10");
      await NodeFS.mkdir(sessionsDir, { recursive: true });
      await NodeFS.writeFile(NodePath.join(sessionsDir, "rollout-1.jsonl"), `${passiveLine}\n`);
      const scanned = await scanCodexRolloutRateLimits({
        environment: { HOME: home },
        home,
        sinceMs: Date.parse("2026-12-01T00:00:00Z"),
      });
      const passiveSnaps = parseCodexRolloutRateLimitLine(passiveLine);
      const cliSnaps = parseCodexRateLimits(
        {
          secondary: { usedPercent: 10, windowDurationMins: 10080, resetsAt: Math.floor(t2 / 1000) + 3600 },
        },
        { email: null, planType: "pro", capturedAtMs: t2 },
      );

      expect(scanned).toHaveLength(1);
      expect(passiveSnaps[0]?.accountKey).toBe("codex-passive");
      expect(cliSnaps[0]?.accountKey).toBe("codex-local");

      store.recordSnapshots([...passiveSnaps, ...cliSnaps]);
      const history = store.queryHistory({ nowMs: Date.parse("2026-12-10T10:30:00Z"), days: 7 });
      expect(history.series.map((s) => `${s.accountKey}:${s.accountLabel}`).sort()).toEqual([
        "codex-local:Codex",
        "codex-passive:Local history",
      ]);
      expect(history.series.every((s) => s.resets.length === 0)).toBe(true);
    } finally {
      store.close();
      await NodeFS.rm(home, { recursive: true, force: true });
    }
  });

  it("sanitizes invalid epoch resets and uses elapsed resetsAtMs directly for estimated reset time", () => {
    const store = new QuotaHistoryStore(":memory:");
    try {
      const nowMs = Date.parse("2026-12-10T14:00:00Z");
      const codexEpoch = parseCodexRateLimitsPayload(
        { plan_type: "pro", primary: { used_percent: 50, window_minutes: 300, resets_at: 0 } },
        { accountKey: "me@example.com", capturedAtMs: nowMs - 1000, source: "cli" },
      );
      const claudeEpoch = claudeLimitsToSnapshots(
        [
          {
            email: "me@example.com",
            planLabel: "Max",
            fetchedAt: new Date(nowMs - 1000).toISOString(),
            windows: [
              {
                id: "weekly",
                label: "Weekly",
                usedPct: 40,
                resetsAt: "1970-01-01T00:00:00Z",
                durationSeconds: 7 * 24 * 3600,
              },
            ],
            error: null,
          },
        ],
        nowMs,
      );
      const elapsedResetMs = Date.parse("2026-12-10T12:00:00Z");
      store.recordSnapshots([
        ...codexEpoch,
        ...claudeEpoch,
        snap({
          accountKey: "elapsed@example.com",
          capturedAtMs: Date.parse("2026-12-10T10:00:00Z"),
          resetsAtMs: elapsedResetMs,
        }),
      ]);

      const history = store.queryHistory({ nowMs, days: 7 });
      expect(QuotaHistoryOutput.safeParse(history).success).toBe(true);
      const elapsedSeries = history.series.find((s) => s.accountKey === "elapsed@example.com");
      expect(elapsedSeries).toMatchObject({
        mostRecentResetAtMs: elapsedResetMs,
        mostRecentResetObserved: false,
        nextResetAtMs: null,
      });
    } finally {
      store.close();
    }
  });

  it("degrades fail-open when node:sqlite is unavailable or dbPath cannot be opened", async () => {
    const noSqlite = createQuotaHistoryService({
      dbPath: ":memory:",
      enablePassiveCodexScan: false,
      loadSqlite: () => null,
      onStorageError: () => {},
    });
    expect(noSqlite.available).toBe(false);
    expect((await noSqlite.getHistory({ days: 7 })).series).toEqual([]);
    noSqlite.close();

    const tmpDir = await NodeFS.mkdtemp(NodePath.join(NodeOS.tmpdir(), "token-tally-qfail-"));
    try {
      const blockingFile = NodePath.join(tmpDir, "not-a-dir");
      await NodeFS.writeFile(blockingFile, "block", "utf8");
      const badPath = createQuotaHistoryService({
        dbPath: NodePath.join(blockingFile, "quota.sqlite"),
        enablePassiveCodexScan: false,
        onStorageError: () => {},
      });
      expect(badPath.available).toBe(false);
      expect(badPath.recordSnapshots([snap()])).toEqual({ recorded: 0, resetsDetected: 0 });
      badPath.close();
    } finally {
      await NodeFS.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it("idempotently migrates legacy claude weekly rows to seven_day without clobbering collisions", async () => {
    const tmpDir = await NodeFS.mkdtemp(NodePath.join(NodeOS.tmpdir(), "token-tally-qmig-"));
    const dbPath = NodePath.join(tmpDir, "quota-history.sqlite");
    const tCollision = Date.parse("2026-12-08T14:00:00Z");
    const tCredit = Date.parse("2026-12-09T10:00:00Z");
    const nowMs = Date.parse("2026-12-10T12:00:00Z");

    try {
      const seed = new QuotaHistoryStore(dbPath);
      try {
        seed.recordSnapshots([
          snap({ provider: "claude", windowId: "weekly", capturedAtMs: tCollision, usedPct: 70, remainingPct: 30 }),
          snap({ provider: "claude", windowId: "seven_day", capturedAtMs: tCollision, usedPct: 55, remainingPct: 45 }),
          snap({ provider: "claude", windowId: "weekly", capturedAtMs: tCredit, usedPct: 0, remainingPct: 100 }),
        ]);
      } finally {
        seed.close();
      }

      const migrated = new QuotaHistoryStore(dbPath);
      try {
        const history = migrated.queryHistory({ nowMs, days: 7 });
        expect(history.series).toHaveLength(1);
        expect(history.series[0]?.windowId).toBe("seven_day");
        const { DatabaseSync } = await import("node:sqlite");
        const db = new DatabaseSync(dbPath);
        try {
          const collision = db
            .prepare(
              `SELECT remaining_pct FROM quota_snapshots WHERE provider = 'claude' AND window_id = 'seven_day' AND captured_at_ms = ?`,
            )
            .get(tCollision) as { remaining_pct: number };
          expect(collision.remaining_pct).toBe(45);
        } finally {
          db.close();
        }
      } finally {
        migrated.close();
      }
    } finally {
      await NodeFS.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it("supports sub-hour bucketMinutes for fine-grained 5h cycle history", () => {
    const store = new QuotaHistoryStore(":memory:");
    const nowMs = Date.parse("2026-12-20T15:00:00Z");
    try {
      store.recordSnapshots([
        snap({
          windowId: "five_hour",
          windowLabel: "Session",
          durationSeconds: 5 * 3600,
          capturedAtMs: Date.parse("2026-12-20T14:05:00Z"),
          usedPct: 10,
          remainingPct: 90,
          resetsAtMs: Date.parse("2026-12-20T18:00:00Z"),
        }),
        snap({
          windowId: "five_hour",
          windowLabel: "Session",
          durationSeconds: 5 * 3600,
          capturedAtMs: Date.parse("2026-12-20T14:15:00Z"),
          usedPct: 22,
          remainingPct: 78,
          resetsAtMs: Date.parse("2026-12-20T18:00:00Z"),
        }),
      ]);
      const history = store.queryHistory({ nowMs, days: 1, bucketMinutes: 10 });
      expect(history.bucketMinutes).toBe(10);
      expect(history.bucketHours).toBe(1);
      const series = history.series[0]!;
      expect(series.bars).toHaveLength(144);
      const observed = series.bars.filter((bar) => bar.remainingPct !== null);
      expect(observed.map((bar) => bar.remainingPct)).toEqual([90, 78]);
      expect(observed[1]!.bucketStartMs - observed[0]!.bucketStartMs).toBe(10 * 60 * 1000);
    } finally {
      store.close();
    }
  });

  it("skips redundant updates when recording identical snapshots and serves populated SQLite non-blockingly", async () => {
    const home = await NodeFS.mkdtemp(NodePath.join(NodeOS.tmpdir(), "token-tally-nonblock-"));
    const nowMs = Date.parse("2026-12-20T15:00:00Z");
    const dbPath = NodePath.join(home, "quota-history.sqlite");
    const service = createQuotaHistoryService({
      home,
      environment: { HOME: home },
      dbPath,
      now: () => nowMs,
      enablePassiveCodexScan: true,
    });
    try {
      const seed = snap({
        capturedAtMs: Date.parse("2026-12-20T14:00:00Z"),
        usedPct: 35,
        remainingPct: 65,
        resetsAtMs: Date.parse("2026-12-24T00:00:00Z"),
      });
      expect(service.recordSnapshots([seed])).toEqual({ recorded: 1, resetsDetected: 0 });
      // Recording the exact same snapshot again should be a no-op.
      expect(service.recordSnapshots([seed])).toEqual({ recorded: 0, resetsDetected: 0 });

      // Add a passive Codex rollout file after seeding SQLite.
      const passiveTs = Date.parse("2026-12-20T14:20:00Z");
      const sessionsDir = NodePath.join(home, ".codex", "sessions", "2026", "12", "20");
      await NodeFS.mkdir(sessionsDir, { recursive: true });
      await NodeFS.writeFile(
        NodePath.join(sessionsDir, "rollout-bg.jsonl"),
        `${JSON.stringify({
          timestamp: new Date(passiveTs).toISOString(),
          type: "event_msg",
          payload: {
            type: "token_count",
            rate_limits: {
              plan_type: "pro",
              secondary: {
                used_percent: 44,
                window_minutes: 10080,
                resets_at: Math.floor(passiveTs / 1000) + 3600,
              },
            },
          },
        })}\n`,
      );

      // First read returns the already-persisted SQLite series immediately while signaling
      // `passiveScanPending: true` as the background scan runs.
      const immediate = await service.getHistory({ days: 7 });
      expect(immediate.series.some((s) => s.accountKey === "me@example.com")).toBe(true);
      expect(immediate.passiveScanPending).toBe(true);

      // Allow the background scan to settle, then confirm passive history was ingested and
      // `passiveScanPending` clears.
      await new Promise((resolve) => setTimeout(resolve, 150));
      const afterScan = await service.getHistory({ days: 7 });
      expect(afterScan.passiveScanPending).toBeUndefined();
      expect(afterScan.series.some((s) => s.accountKey === "codex-passive")).toBe(true);
    } finally {
      service.close();
      await NodeFS.rm(home, { recursive: true, force: true });
    }
  });

  it("stages rollout fingerprints until persistence succeeds, widens coverage on 90d reads, and scans resumed sessions in older directories", async () => {
    const home = await NodeFS.mkdtemp(NodePath.join(NodeOS.tmpdir(), "token-tally-fp-"));
    const nowMs = Date.parse("2026-12-20T15:00:00Z");
    const dbPath = NodePath.join(home, "quota-history.sqlite");
    const oldSampleMs = Date.parse("2026-11-05T10:00:00Z"); // 45 days before nowMs
    const recentSampleMs = Date.parse("2026-12-20T14:00:00Z");

    // Put a resumed session file in an old YYYY/MM/DD folder with recent mtime.
    const oldDir = NodePath.join(home, ".codex", "sessions", "2025", "01", "05");
    await NodeFS.mkdir(oldDir, { recursive: true });
    const makeLine = (ts: number, used: number) =>
      JSON.stringify({
        timestamp: new Date(ts).toISOString(),
        type: "event_msg",
        payload: {
          type: "token_count",
          rate_limits: {
            plan_type: "pro",
            secondary: {
              used_percent: used,
              window_minutes: 10080,
              resets_at: Math.floor(ts / 1000) + 3600,
            },
          },
        },
      });
    const rolloutPath = NodePath.join(oldDir, "rollout-resumed.jsonl");
    await NodeFS.writeFile(
      rolloutPath,
      `${makeLine(oldSampleMs, 70)}\n${makeLine(recentSampleMs, 30)}\n`,
    );

    const { DatabaseSync } = await import("node:sqlite");
    let clockMs = nowMs;
    const service = createQuotaHistoryService({
      home,
      environment: { HOME: home },
      dbPath,
      now: () => clockMs,
      enablePassiveCodexScan: true,
      onStorageError: () => {},
    });
    try {
      // Force initial SQLite insert failure via a temporary trigger.
      const blocker = new DatabaseSync(dbPath);
      blocker.exec(
        "CREATE TRIGGER fail_once BEFORE INSERT ON quota_snapshots BEGIN SELECT RAISE(ABORT, 'injected failure'); END;",
      );
      blocker.close();

      const failed = await service.getHistory({ days: 30 });
      expect(failed.series).toHaveLength(0);

      // Remove trigger; after failure backoff expires, retry must re-import because fingerprints
      // did not advance on failure.
      const unblocker = new DatabaseSync(dbPath);
      unblocker.exec("DROP TRIGGER fail_once;");
      unblocker.close();

      clockMs += 20_000;
      const recovered30 = await service.getHistory({ days: 30 });
      const passive30 = recovered30.series.find((s) => s.accountKey === "codex-passive");
      expect(passive30?.currentRemainingPct).toBe(70); // 100 - 30 from resumed old-dir file

      // Widening from 30d to 90d must still pick up the 45-day-old sample from the unchanged file.
      await service.warmPassiveScan(90);
      const history90 = await service.getHistory({ days: 90 });
      const passive90 = history90.series.find((s) => s.accountKey === "codex-passive");
      const observed90 = (passive90?.bars ?? []).filter((b) => b.remainingPct !== null);
      expect(observed90.some((b) => b.remainingPct === 30)).toBe(true); // 100 - 70 from 45d ago
      expect(observed90.some((b) => b.remainingPct === 70)).toBe(true);
    } finally {
      service.close();
      await NodeFS.rm(home, { recursive: true, force: true });
    }
  });

  it("stops immediate polling on persistent ingestion failure and recovers older samples after retention narrows and restores", async () => {
    const home = await NodeFS.mkdtemp(NodePath.join(NodeOS.tmpdir(), "token-tally-r2-"));
    let clockMs = Date.parse("2026-12-20T15:00:00Z");
    const dbPath = NodePath.join(home, "quota-history.sqlite");
    const threeDaysAgo = clockMs - 3 * 24 * 3600 * 1000;
    const sixHoursAgo = clockMs - 6 * 3600 * 1000;
    const recentTs = clockMs - 30 * 60 * 1000;

    const sessionsDir = NodePath.join(home, ".codex", "sessions", "2026", "12", "20");
    await NodeFS.mkdir(sessionsDir, { recursive: true });
    const makeLine = (ts: number, used: number) =>
      JSON.stringify({
        timestamp: new Date(ts).toISOString(),
        type: "event_msg",
        payload: {
          type: "token_count",
          rate_limits: {
            plan_type: "pro",
            secondary: {
              used_percent: used,
              window_minutes: 10080,
              resets_at: Math.floor(ts / 1000) + 3600,
            },
          },
        },
      });
    await NodeFS.writeFile(
      NodePath.join(sessionsDir, "rollout-edge.jsonl"),
      `${makeLine(threeDaysAgo, 80)}\n${makeLine(sixHoursAgo, 50)}\n${makeLine(recentTs, 25)}\n`,
    );

    const { DatabaseSync } = await import("node:sqlite");
    let retentionDays: number | null = 90;
    let storageErrors = 0;
    const service = createQuotaHistoryService({
      home,
      environment: { HOME: home },
      dbPath,
      now: () => clockMs,
      enablePassiveCodexScan: true,
      getRetentionDays: () => retentionDays,
      onStorageError: () => {
        storageErrors += 1;
      },
    });
    try {
      // Seed unrelated history so passive backfill runs in the background.
      service.recordSnapshots([
        snap({
          provider: "claude",
          accountKey: "c@example.com",
          capturedAtMs: recentTs,
          usedPct: 10,
          remainingPct: 90,
        }),
      ]);

      // 1. Persistent SQLite failure trigger: polling every 350ms must terminate after 1 failure.
      const blocker = new DatabaseSync(dbPath);
      blocker.exec(
        "CREATE TRIGGER fail_codex BEFORE INSERT ON quota_snapshots WHEN NEW.provider = 'codex' BEGIN SELECT RAISE(ABORT, 'persistent fail'); END;",
      );
      blocker.close();

      const first = await service.getHistory({ days: 7 });
      expect(first.passiveScanPending).toBe(true);
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(storageErrors).toBe(1);

      for (let i = 0; i < 5; i += 1) {
        clockMs += 350;
        const poll = await service.getHistory({ days: 7 });
        expect(poll.passiveScanPending).toBeUndefined();
      }
      expect(storageErrors).toBe(1);

      // Remove failure trigger and advance past backoff -> retry succeeds.
      const unblocker = new DatabaseSync(dbPath);
      unblocker.exec("DROP TRIGGER fail_codex;");
      unblocker.close();
      clockMs += 20_000;

      // 2. Narrow retention from 90d -> 1d mid-flight during ingestion, then restore to 90d.
      const narrowStart = await service.getHistory({ days: 30 });
      retentionDays = 1;
      expect(narrowStart.passiveScanPending).toBe(true);
      await new Promise((resolve) => setTimeout(resolve, 150));

      const narrowed = await service.getHistory({ days: 30 });
      const passiveNarrowed = narrowed.series.find((s) => s.accountKey === "codex-passive");
      const observedNarrowed = (passiveNarrowed?.bars ?? [])
        .filter((b) => b.remainingPct !== null)
        .map((b) => b.remainingPct);
      expect(observedNarrowed).toEqual([50, 75]); // 3-day-old sample excluded by 1-day retention

      // Restore 90-day retention and rescan in the same service instance -> 3-day-old sample recovers!
      retentionDays = 90;
      clockMs += 6 * 60 * 1000;
      const restoreKick = await service.getHistory({ days: 30 });
      if (restoreKick.passiveScanPending) {
        await new Promise((resolve) => setTimeout(resolve, 150));
      }
      const restored = await service.getHistory({ days: 30 });
      const passiveRestored = restored.series.find((s) => s.accountKey === "codex-passive");
      const observedRestored = (passiveRestored?.bars ?? [])
        .filter((b) => b.remainingPct !== null)
        .map((b) => b.remainingPct);
      expect(observedRestored).toEqual([20, 50, 75]);
    } finally {
      service.close();
      await NodeFS.rm(home, { recursive: true, force: true });
    }
  });

  it("rechecks disabled settings and enforces retention during background passive ingestion", async () => {
    const home = await NodeFS.mkdtemp(NodePath.join(NodeOS.tmpdir(), "token-tally-ret-"));
    const nowMs = Date.parse("2026-12-20T15:00:00Z");
    const dbPath = NodePath.join(home, "quota-history.sqlite");
    const threeDaysAgo = nowMs - 3 * 24 * 3600 * 1000;
    const recentTs = nowMs - 30 * 60 * 1000;

    const sessionsDir = NodePath.join(home, ".codex", "sessions", "2026", "12", "20");
    await NodeFS.mkdir(sessionsDir, { recursive: true });
    const makeLine = (ts: number, used: number) =>
      JSON.stringify({
        timestamp: new Date(ts).toISOString(),
        type: "event_msg",
        payload: {
          type: "token_count",
          rate_limits: {
            plan_type: "pro",
            secondary: {
              used_percent: used,
              window_minutes: 10080,
              resets_at: Math.floor(ts / 1000) + 3600,
            },
          },
        },
      });
    await NodeFS.writeFile(
      NodePath.join(sessionsDir, "rollout-ret.jsonl"),
      `${makeLine(threeDaysAgo, 80)}\n${makeLine(recentTs, 25)}\n`,
    );

    let passiveEnabled = true;
    const service = createQuotaHistoryService({
      home,
      environment: { HOME: home },
      dbPath,
      now: () => nowMs,
      isPassiveCodexScanEnabled: () => passiveEnabled,
      getRetentionDays: () => 1,
    });
    try {
      // Seed an unrelated snapshot so foreground prune runs before background scan commits.
      service.recordSnapshots([
        snap({
          provider: "claude",
          accountKey: "c@example.com",
          capturedAtMs: recentTs,
          usedPct: 10,
          remainingPct: 90,
        }),
      ]);
      // Start background scan then immediately disable passive scanning mid-flight.
      const first = await service.getHistory({ days: 7 });
      passiveEnabled = false;
      expect(first.passiveScanPending).toBe(true);
      await new Promise((resolve) => setTimeout(resolve, 150));
      const afterDisable = await service.getHistory({ days: 7 });
      expect(afterDisable.series.some((s) => s.accountKey === "codex-passive")).toBe(false);

      // Re-enable passive scanning: 3-day-old sample must NOT survive 1-day retention policy.
      passiveEnabled = true;
      await service.warmPassiveScan(7);
      const afterRetention = await service.getHistory({ days: 7 });
      const passive = afterRetention.series.find((s) => s.accountKey === "codex-passive");
      const observed = (passive?.bars ?? []).filter((b) => b.remainingPct !== null);
      expect(observed.map((b) => b.remainingPct)).toEqual([75]); // only recentTs (100 - 25), not threeDaysAgo (20)
    } finally {
      service.close();
      await NodeFS.rm(home, { recursive: true, force: true });
    }
  });

  it("classifies early resetsAt rollovers as rebound and scheduled rollovers as scheduled across providers", () => {
    const store = new QuotaHistoryStore(":memory:");
    try {
      const nowMs = Date.parse("2026-12-20T18:00:00Z");
      const schedPrevReset = Date.parse("2026-12-10T12:00:00Z");
      const earlyPrevReset = Date.parse("2026-12-17T12:00:00Z");

      store.recordSnapshots([
        // Codex: one scheduled reset (after prev.resetsAtMs), one early reset (48h before prev.resetsAtMs).
        snap({
          provider: "codex",
          accountKey: "u@example.com",
          capturedAtMs: Date.parse("2026-12-10T10:00:00Z"),
          usedPct: 80,
          remainingPct: 20,
          resetsAtMs: schedPrevReset,
        }),
        snap({
          provider: "codex",
          accountKey: "u@example.com",
          capturedAtMs: Date.parse("2026-12-10T13:00:00Z"),
          usedPct: 0,
          remainingPct: 100,
          resetsAtMs: earlyPrevReset,
        }),
        snap({
          provider: "codex",
          accountKey: "u@example.com",
          capturedAtMs: Date.parse("2026-12-15T12:00:00Z"),
          usedPct: 0,
          remainingPct: 100,
          resetsAtMs: Date.parse("2026-12-22T12:00:00Z"),
        }),
        // Claude: early provider reset (3 days before prev resetsAt).
        snap({
          provider: "claude",
          accountKey: "c@example.com",
          windowId: "seven_day",
          capturedAtMs: Date.parse("2026-12-14T10:00:00Z"),
          usedPct: 75,
          remainingPct: 25,
          resetsAtMs: Date.parse("2026-12-18T10:00:00Z"),
          source: "oauth",
        }),
        snap({
          provider: "claude",
          accountKey: "c@example.com",
          windowId: "seven_day",
          capturedAtMs: Date.parse("2026-12-15T10:00:00Z"),
          usedPct: 0,
          remainingPct: 100,
          resetsAtMs: Date.parse("2026-12-22T10:00:00Z"),
          source: "oauth",
        }),
        // Antigravity: early provider reset (2 days before prev resetsAt) and jitter-tolerant scheduled reset (30s early).
        snap({
          provider: "antigravity",
          accountKey: "a@example.com",
          windowId: "gemini-weekly",
          capturedAtMs: Date.parse("2026-12-10T11:00:00Z"),
          usedPct: 90,
          remainingPct: 10,
          resetsAtMs: Date.parse("2026-12-10T12:00:00Z"),
          source: "cli",
        }),
        snap({
          provider: "antigravity",
          accountKey: "a@example.com",
          windowId: "gemini-weekly",
          capturedAtMs: Date.parse("2026-12-10T11:59:30Z"),
          usedPct: 0,
          remainingPct: 100,
          resetsAtMs: Date.parse("2026-12-17T12:00:00Z"),
          source: "cli",
        }),
        snap({
          provider: "antigravity",
          accountKey: "a@example.com",
          windowId: "gemini-weekly",
          capturedAtMs: Date.parse("2026-12-15T12:00:00Z"),
          usedPct: 0,
          remainingPct: 100,
          resetsAtMs: Date.parse("2026-12-22T12:00:00Z"),
          source: "cli",
        }),
      ]);

      const history = store.queryHistory({ nowMs, days: 30 });
      const codex = history.series.find((s) => s.provider === "codex");
      const claude = history.series.find((s) => s.provider === "claude");
      const ag = history.series.find((s) => s.provider === "antigravity");

      expect(codex?.resets.map((r) => r.reason)).toEqual(["scheduled", "rebound"]);
      expect(claude?.resets.map((r) => r.reason)).toEqual(["rebound"]);
      expect(ag?.resets.map((r) => r.reason)).toEqual(["scheduled", "rebound"]);
      for (const provider of ["codex", "claude", "antigravity"] as const) {
        expect(store.queryHistory({ nowMs, days: 30, provider }).series).toEqual(
          history.series.filter((series) => series.provider === provider),
        );
      }
    } finally {
      store.close();
    }
  });

  it("idempotently migrates pre-existing misclassified early scheduled resets on reopen", async () => {
    const tmpDir = await NodeFS.mkdtemp(NodePath.join(NodeOS.tmpdir(), "token-tally-early-mig-"));
    const dbPath = NodePath.join(tmpDir, "quota-history.sqlite");
    const nowMs = Date.parse("2026-12-20T18:00:00Z");

    try {
      const store1 = new QuotaHistoryStore(dbPath);
      store1.recordSnapshots([
        snap({
          capturedAtMs: Date.parse("2026-12-10T10:00:00Z"),
          usedPct: 80,
          remainingPct: 20,
          resetsAtMs: Date.parse("2026-12-15T10:00:00Z"),
        }),
        snap({
          capturedAtMs: Date.parse("2026-12-12T10:00:00Z"),
          usedPct: 0,
          remainingPct: 100,
          resetsAtMs: Date.parse("2026-12-19T10:00:00Z"),
        }),
      ]);
      store1.close();

      // Simulate a legacy DB row where the early rollover was stored with reason = 'scheduled'.
      const { DatabaseSync } = await import("node:sqlite");
      const rawDb = new DatabaseSync(dbPath);
      rawDb.exec("UPDATE quota_resets SET reason = 'scheduled'");
      rawDb.close();

      const store2 = new QuotaHistoryStore(dbPath);
      try {
        const series = store2.queryHistory({ nowMs, days: 30 }).series[0];
        expect(series?.resets).toHaveLength(1);
        expect(series?.resets[0]?.reason).toBe("rebound");
      } finally {
        store2.close();
      }
    } finally {
      await NodeFS.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it("auto-detects external credit redemptions from availableCount drops while ignoring expirations and matches codex-passive", () => {
    const store = new QuotaHistoryStore(":memory:");
    try {
      const t0 = Date.parse("2026-12-15T10:00:00Z");
      const tBefore = Date.parse("2026-12-15T10:05:00Z");
      const tReset = Date.parse("2026-12-15T10:12:00Z");
      const tPoll = Date.parse("2026-12-15T10:30:00Z");
      const tExpirePoll = Date.parse("2026-12-16T12:00:00Z");
      const tLaterReset = Date.parse("2026-12-16T11:50:00Z");
      const nowMs = Date.parse("2026-12-16T13:00:00Z");

      // Initial balance observation: 2 unexpired credits (earliest expires Dec 16 11:00Z).
      store.observeResetCreditBalances(
        [
          {
            provider: "codex",
            email: "me@example.com",
            availableCount: 2,
            options: [
              {
                creditId: null,
                label: "Codex reset",
                description: "Resets",
                availableCount: 2,
                expiresAt: "2026-12-16T11:00:00Z",
              },
            ],
          },
        ],
        t0,
      );

      // Early reset happens in codex-passive (rollout logs have no email).
      store.recordSnapshots([
        snap({
          provider: "codex",
          accountKey: "codex-passive",
          capturedAtMs: tBefore,
          usedPct: 95,
          remainingPct: 5,
          resetsAtMs: Date.parse("2026-12-20T10:00:00Z"),
          source: "passive",
        }),
        snap({
          provider: "codex",
          accountKey: "codex-passive",
          capturedAtMs: tReset,
          usedPct: 0,
          remainingPct: 100,
          resetsAtMs: Date.parse("2026-12-22T10:00:00Z"),
          source: "passive",
        }),
      ]);

      // Before credit poll observes drop, early reset is classified as rebound.
      expect(store.queryHistory({ nowMs, days: 7 }).series[0]?.resets[0]?.reason).toBe("rebound");

      // Credit poll observes drop 2 -> 1 while earliest credit has NOT expired (10:30 < Dec 16 11:00).
      const inferred = store.observeResetCreditBalances(
        [
          {
            provider: "codex",
            email: "me@example.com",
            availableCount: 1,
            options: [
              {
                creditId: null,
                label: "Codex reset",
                description: "Resets",
                availableCount: 1,
                expiresAt: "2026-12-16T11:00:00Z",
              },
            ],
          },
        ],
        tPoll,
      );
      expect(inferred).toBe(1);
      expect(store.queryHistory({ nowMs, days: 7 }).series[0]?.resets[0]?.reason).toBe(
        "credit_redeemed",
      );

      // Next day: early provider reset happens at 11:50Z, and the remaining credit expired at 11:00Z (1 -> 0).
      store.recordSnapshots([
        snap({
          provider: "codex",
          accountKey: "codex-passive",
          capturedAtMs: tLaterReset,
          usedPct: 0,
          remainingPct: 100,
          resetsAtMs: Date.parse("2026-12-23T11:50:00Z"),
          source: "passive",
        }),
      ]);
      const expiredDrop = store.observeResetCreditBalances(
        [
          {
            provider: "codex",
            email: "me@example.com",
            availableCount: 0,
            options: [],
          },
        ],
        tExpirePoll,
      );
      expect(expiredDrop).toBe(0);
      expect(store.queryHistory({ nowMs, days: 7 }).series[0]?.resets.map((r) => r.reason)).toEqual([
        "credit_redeemed",
        "rebound",
      ]);
    } finally {
      store.close();
    }
  });

  it("rolls back credit redemption markers and resets atomically when reset reconstruction fails", () => {
    const db = new DatabaseSync(":memory:");
    const store = new QuotaHistoryStore({ db, ownsDb: false });
    const t1 = Date.parse("2026-12-15T10:00:00Z");
    const t2 = Date.parse("2026-12-15T10:30:00Z");
    const nowMs = Date.parse("2026-12-15T11:00:00Z");
    try {
      store.recordSnapshots([
        snap({
          provider: "claude",
          accountKey: "alice@example.com",
          capturedAtMs: t1,
          usedPct: 90,
          remainingPct: 10,
          resetsAtMs: Date.parse("2026-12-15T14:00:00Z"),
        }),
        snap({
          provider: "claude",
          accountKey: "alice@example.com",
          capturedAtMs: t2,
          usedPct: 0,
          remainingPct: 100,
          resetsAtMs: Date.parse("2026-12-15T15:30:00Z"),
        }),
      ]);
      expect(store.queryHistory({ nowMs, days: 1 }).series[0]?.resets.map((r) => r.reason)).toEqual([
        "rebound",
      ]);

      // Inject an abort during reset reinsertion and verify the entire redemption rolls back.
      db.exec(`
        CREATE TRIGGER abort_reset_insert
        BEFORE INSERT ON quota_resets
        BEGIN
          SELECT RAISE(ABORT, 'injected reset failure');
        END;
      `);
      expect(() =>
        store.recordCreditRedemption({
          provider: "claude",
          accountKey: "alice@example.com",
          atMs: t2,
        }),
      ).toThrow("injected reset failure");

      // Both the previous reset and absence of marker remain intact, so retrying succeeds.
      expect(store.queryHistory({ nowMs, days: 1 }).series[0]?.resets.map((r) => r.reason)).toEqual([
        "rebound",
      ]);
      db.exec("DROP TRIGGER abort_reset_insert;");

      store.recordCreditRedemption({
        provider: "claude",
        accountKey: "alice@example.com",
        atMs: t2,
      });
      expect(store.queryHistory({ nowMs, days: 1 }).series[0]?.resets.map((r) => r.reason)).toEqual([
        "credit_redeemed",
      ]);
    } finally {
      db.close();
    }
  });

  it("closes owned SQLite handles on init failure, retries after backoff, and prunes on write paths", async () => {
    const tmpDir = await NodeFS.mkdtemp(NodePath.join(NodeOS.tmpdir(), "quota-lifecycle-"));
    try {
      // 1. Owned SQLite handle is closed if schema init throws.
      const closedEvents: number[] = [];
      class FailingDb {
        exec(): void {
          throw new Error("schema init failed");
        }
        prepare(): never {
          throw new Error("unreachable");
        }
        close(): void {
          closedEvents.push(1);
        }
      }
      expect(
        () =>
          new QuotaHistoryStore({
            path: ":memory:",
            loadSqlite: () => FailingDb as unknown as typeof DatabaseSync,
          }),
      ).toThrow("schema init failed");
      expect(closedEvents).toEqual([1]);

      // 2. Service retries initialization after 30s backoff once blocker is cleared.
      const blocker = NodePath.join(tmpDir, "db-blocker");
      await NodeFS.writeFile(blocker, "not-a-dir");
      const dbPath = NodePath.join(blocker, "nested", "quota.sqlite");
      let clock = Date.parse("2026-12-10T00:00:00Z");
      const errors: unknown[] = [];
      const service = createQuotaHistoryService({
        dbPath,
        now: () => clock,
        enablePassiveCodexScan: false,
        getRetentionDays: () => 1,
        onStorageError: (err) => errors.push(err),
      });
      expect(service.available).toBe(false);
      expect(errors.length).toBe(1);

      await NodeFS.rm(blocker);
      // Still within 30s backoff -> stays unavailable.
      clock += 29_999;
      expect(service.available).toBe(false);
      // After 30s -> recovers cleanly.
      clock += 1;
      expect(service.available).toBe(true);

      // 3. Sustained hourly writes prune expired snapshots without calling getHistory().
      const startMs = clock;
      for (let h = 0; h < 72; h += 1) {
        clock = startMs + h * 3600_000;
        service.recordSnapshots([
          snap({
            capturedAtMs: clock,
            usedPct: h % 100,
            remainingPct: 100 - (h % 100),
            resetsAtMs: clock + 5 * 3600_000,
          }),
        ]);
      }
      service.close();

      // Inspect raw SQLite row count directly without invoking getHistory().
      const rawDb = new DatabaseSync(dbPath, { readOnly: true });
      try {
        const row = rawDb.prepare("SELECT COUNT(*) AS cnt FROM quota_snapshots").get() as {
          cnt: number;
        };
        expect(row.cnt).toBeLessThanOrEqual(26);
      } finally {
        rawDb.close();
      }
    } finally {
      await NodeFS.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it("matches full reset reconstruction across chronological appends, nearby credits, and out-of-order inserts", () => {
    const incremental = new QuotaHistoryStore(":memory:");
    const batch = new QuotaHistoryStore(":memory:");
    const t0 = Date.parse("2026-12-15T00:00:00Z");
    const samples: QuotaSnapshotInput[] = [
      snap({ capturedAtMs: t0, usedPct: 30, remainingPct: 70, resetsAtMs: t0 + 5 * 3600_000 }),
      snap({
        capturedAtMs: t0 + 2 * 3600_000,
        usedPct: 80,
        remainingPct: 20,
        resetsAtMs: t0 + 5 * 3600_000,
      }),
      // Scheduled rollover
      snap({
        capturedAtMs: t0 + 6 * 3600_000,
        usedPct: 5,
        remainingPct: 95,
        resetsAtMs: t0 + 11 * 3600_000,
      }),
      // Mid-cycle rebound
      snap({
        capturedAtMs: t0 + 8 * 3600_000,
        usedPct: 60,
        remainingPct: 40,
        resetsAtMs: t0 + 11 * 3600_000,
      }),
      snap({
        capturedAtMs: t0 + 9 * 3600_000,
        usedPct: 0,
        remainingPct: 100,
        resetsAtMs: t0 + 14 * 3600_000,
      }),
    ];
    try {
      for (const sample of samples) {
        incremental.recordSnapshots([sample]);
      }
      batch.recordSnapshots(samples);

      const nowMs = t0 + 12 * 3600_000;
      const incResets = incremental.queryHistory({ nowMs, days: 1 }).series[0]?.resets;
      const batchResets = batch.queryHistory({ nowMs, days: 1 }).series[0]?.resets;
      expect(incResets).toEqual(batchResets);
      expect(incResets?.map((r) => r.reason)).toEqual(["scheduled", "rebound"]);

      // Out-of-order historical insert falls back to full rebuild and stays identical.
      const backfill = snap({
        capturedAtMs: t0 + 3 * 3600_000,
        usedPct: 95,
        remainingPct: 5,
        resetsAtMs: t0 + 5 * 3600_000,
      });
      incremental.recordSnapshots([backfill]);
      batch.recordSnapshots([backfill]);
      expect(incremental.queryHistory({ nowMs, days: 1 }).series[0]?.resets).toEqual(
        batch.queryHistory({ nowMs, days: 1 }).series[0]?.resets,
      );
    } finally {
      incremental.close();
      batch.close();
    }
  });

  it("streams grown rollout files incrementally and propagates directory read errors", async () => {
    const home = await NodeFS.mkdtemp(NodePath.join(NodeOS.tmpdir(), "token-tally-rollout-"));
    const sessionsDir = NodePath.join(home, ".codex", "sessions", "2026", "12", "20");
    await NodeFS.mkdir(sessionsDir, { recursive: true });
    const filePath = NodePath.join(sessionsDir, "rollout-grow.jsonl");
    const t0 = Date.parse("2026-12-20T10:00:00Z");
    const line = (ts: number, used: number) =>
      JSON.stringify({
        timestamp: new Date(ts).toISOString(),
        type: "event_msg",
        payload: {
          type: "token_count",
          rate_limits: {
            plan_type: "pro",
            secondary: {
              used_percent: used,
              window_minutes: 10080,
              resets_at: Math.floor(ts / 1000) + 3600,
            },
          },
        },
      });
    try {
      await NodeFS.writeFile(
        filePath,
        `${line(t0, 20)}\n${line(t0 + 20 * 60_000, 40)}\n`,
      );
      const env = { HOME: home, CODEX_HOME: NodePath.join(home, ".codex") };
      const first = await scanCodexRolloutRateLimitsWithFingerprints({
        environment: env,
        home,
        sinceMs: t0 - 60_000,
      });
      expect(first.hadReadErrors).toBe(false);
      expect(first.snapshots.map((s) => s.usedPct)).toEqual([20, 40]);

      // Grow the file by appending one new bucketed line; incremental read merges with cached buckets.
      await NodeFS.appendFile(filePath, `${line(t0 + 40 * 60_000, 65)}\n`);
      const grown = await scanCodexRolloutRateLimitsWithFingerprints({
        environment: env,
        home,
        sinceMs: t0 - 60_000,
      });
      expect(grown.hadReadErrors).toBe(false);
      expect(grown.snapshots.map((s) => s.usedPct)).toEqual([20, 40, 65]);

      // Truncated/rewritten file falls back to full stream from offset 0.
      await NodeFS.writeFile(filePath, `${line(t0 + 60 * 60_000, 12)}\n`);
      const rewritten = await scanCodexRolloutRateLimitsWithFingerprints({
        environment: env,
        home,
        sinceMs: t0 - 60_000,
      });
      expect(rewritten.hadReadErrors).toBe(false);
      expect(rewritten.snapshots.map((s) => s.usedPct)).toEqual([12]);

      // Non-ENOENT/ENOTDIR directory discovery failure must set hadReadErrors.
      const errored = await scanCodexRolloutRateLimitsWithFingerprints({
        environment: { HOME: home, CODEX_HOME: `${home}\0invalid` },
        home,
        sinceMs: t0 - 60_000,
      });
      expect(errored.hadReadErrors).toBe(true);
    } finally {
      await NodeFS.rm(home, { recursive: true, force: true });
    }
  });

  it("keeps passive Codex limits apart per account home and reads a linked session folder once", async () => {
    const home = await NodeFS.mkdtemp(NodePath.join(NodeOS.tmpdir(), "token-tally-rl-accounts-"));
    const nowMs = Date.parse("2026-12-20T15:00:00Z");
    const capturedAtMs = Date.parse("2026-12-20T14:20:00Z");
    const rollout = async (codexHome: string, usedPct: number) => {
      const sessions = NodePath.join(codexHome, "sessions", "2026", "12", "20");
      await NodeFS.mkdir(sessions, { recursive: true });
      await NodeFS.writeFile(
        NodePath.join(sessions, "rollout-a.jsonl"),
        `${JSON.stringify({
          timestamp: new Date(capturedAtMs).toISOString(),
          type: "event_msg",
          payload: {
            type: "token_count",
            rate_limits: {
              secondary: {
                used_percent: usedPct,
                window_minutes: 10080,
                resets_at: Math.floor(capturedAtMs / 1000) + 3600,
              },
            },
          },
        })}\n`,
      );
    };
    const managed = NodePath.join(home, "managed");
    const linked = NodePath.join(home, "linked");
    await rollout(NodePath.join(home, ".codex"), 10);
    await rollout(managed, 70);
    await NodeFS.mkdir(linked);
    await NodeFS.symlink(
      NodePath.join(home, ".codex", "sessions"),
      NodePath.join(linked, "sessions"),
      "junction",
    );
    const providers = {
      "codex-work": { extends: "codex", instanceSettings: { codexHome: { mode: "managed" } } },
      "codex-linked": {
        extends: "codex",
        instanceSettings: { codexHome: { mode: "custom", path: linked } },
      },
    };
    const service = createQuotaHistoryService({
      dbPath: NodePath.join(home, "quota-history.sqlite"),
      environment: {},
      home,
      now: () => nowMs,
      paseo: {
        config: { get: async () => ({ config: { providers } }) },
        providers: {
          snapshot: async () => ({
            entries: [{ provider: "codex-work", instanceSettings: { managedDirPath: managed } }],
          }),
        },
      },
    });
    try {
      await service.warmPassiveScan(30);
      const { series } = await service.getHistory({ days: 7 });
      expect(
        series
          .map((s) => [s.accountKey.replace(/:[0-9a-f]{12}$/, ":<home>"), s.accountLabel, s.currentRemainingPct])
          .sort(),
      ).toEqual([
        ["codex-passive", "Local history", 90],
        ["codex-passive:<home>", "Local history · codex-work", 30],
      ]);
    } finally {
      service.close();
      await NodeFS.rm(home, { recursive: true, force: true });
    }
  });
});
