import * as NodeFS from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { describe, expect, it } from "vitest";

import { QuotaHistoryOutput, type QuotaSnapshotInput } from "../../shared/contracts/quota.js";
import { parseCodexRateLimits } from "../resetCredits/codex.js";
import { parseCodexRolloutRateLimitLine, scanCodexRolloutRateLimits } from "./codexRolloutQuota.js";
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
});
