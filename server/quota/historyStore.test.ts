import * as NodeFS from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { describe, expect, it } from "vitest";

import { QuotaHistoryOutput, type QuotaSnapshotInput } from "../../shared/contracts/quota.js";
import { parseCodexRateLimits } from "../resetCredits/codex.js";
import { parseCodexRolloutRateLimitLine, scanCodexRolloutRateLimits } from "./codexRolloutQuota.js";
import { QuotaHistoryStore, detectQuotaResetTransition } from "./historyStore.js";
import { claudeLimitsToSnapshots, codexWindowMeta, parseCodexRateLimitsPayload } from "./normalize.js";
import { createQuotaHistoryService } from "./service.js";

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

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

describe("detectQuotaResetTransition", () => {
  it("detects scheduled rollover when resetsAtMs advances beyond jitter", () => {
    const prev = {
      provider: "codex" as const,
      accountKey: "me@example.com",
      windowId: "weekly",
      capturedAtMs: Date.parse("2026-12-04T23:00:00Z"),
      remainingPct: 8,
      resetsAtMs: Date.parse("2026-12-05T00:00:00Z"),
    };
    const next = {
      capturedAtMs: Date.parse("2026-12-05T01:00:00Z"),
      remainingPct: 100,
      resetsAtMs: Date.parse("2026-12-12T00:00:00Z"),
    };
    const event = detectQuotaResetTransition(prev, next);
    expect(event).toMatchObject({
      reason: "scheduled",
      detectedAtMs: Date.parse("2026-12-05T00:00:00Z"),
      beforeRemainingPct: 8,
      afterRemainingPct: 100,
    });
  });

  it("attributes a reset to credit_redeemed when a credit redemption occurred nearby", () => {
    const prev = {
      provider: "claude" as const,
      accountKey: "me@example.com",
      windowId: "five_hour",
      capturedAtMs: Date.parse("2026-12-05T10:00:00Z"),
      remainingPct: 2,
      resetsAtMs: Date.parse("2026-12-05T14:00:00Z"),
    };
    const next = {
      capturedAtMs: Date.parse("2026-12-05T10:05:00Z"),
      remainingPct: 100,
      resetsAtMs: Date.parse("2026-12-05T15:05:00Z"),
    };
    const event = detectQuotaResetTransition(prev, next, [Date.parse("2026-12-05T10:03:00Z")]);
    expect(event?.reason).toBe("credit_redeemed");
  });

  it("detects rebound when remainingPct jumps >= 15% without reset timestamp metadata", () => {
    const prev = {
      provider: "antigravity" as const,
      accountKey: "me@example.com",
      windowId: "gemini-pro",
      capturedAtMs: Date.parse("2026-12-05T10:00:00Z"),
      remainingPct: 20,
      resetsAtMs: null,
    };
    const next = {
      capturedAtMs: Date.parse("2026-12-05T15:00:00Z"),
      remainingPct: 100,
      resetsAtMs: null,
    };
    expect(detectQuotaResetTransition(prev, next)?.reason).toBe("rebound");
  });
});

describe("QuotaHistoryStore", () => {
  it("stores snapshots, detects resets across out-of-order inserts, and builds aligned bars", () => {
    const store = new QuotaHistoryStore(":memory:");
    try {
      const resetAt = Date.parse("2026-12-05T00:00:00Z");
      const nowMs = Date.parse("2026-12-10T12:00:00Z");
      // Insert out of chronological order (simulating passive backfill arriving after live read).
      store.recordSnapshots([
        snap({
          capturedAtMs: Date.parse("2026-12-10T07:00:00Z"),
          usedPct: 100,
          remainingPct: 0,
          resetsAtMs: Date.parse("2026-12-12T00:00:00Z"),
        }),
        snap({
          capturedAtMs: Date.parse("2026-12-05T06:00:00Z"),
          usedPct: 0,
          remainingPct: 100,
          resetsAtMs: Date.parse("2026-12-12T00:00:00Z"),
        }),
        snap({
          capturedAtMs: Date.parse("2026-12-04T18:00:00Z"),
          usedPct: 92,
          remainingPct: 8,
          resetsAtMs: resetAt,
        }),
      ]);

      const history = store.queryHistory({ nowMs, days: 10, bucketHours: 12 });
      expect(history.series).toHaveLength(1);
      const series = history.series[0]!;
      expect(series.currentRemainingPct).toBe(0);
      expect(series.mostRecentResetAtMs).toBe(resetAt);
      expect(series.mostRecentResetObserved).toBe(true);
      expect(series.mostRecentResetReason).toBe("scheduled");
      expect(series.nextResetAtMs).toBe(Date.parse("2026-12-12T00:00:00Z"));
      expect(series.bars.some((bar) => bar.hasReset)).toBe(true);
      expect(series.bars.filter((bar) => bar.remainingPct !== null)).toHaveLength(3);
    } finally {
      store.close();
    }
  });

  it("infers most recent reset from nextResetAtMs - durationSeconds when no rollover was observed yet", () => {
    const store = new QuotaHistoryStore(":memory:");
    try {
      const nextReset = Date.parse("2026-12-12T00:00:00Z");
      store.recordSnapshots([
        snap({
          capturedAtMs: Date.parse("2026-12-10T10:00:00Z"),
          usedPct: 30,
          remainingPct: 70,
          resetsAtMs: nextReset,
          durationSeconds: 7 * 24 * 3600,
        }),
      ]);
      const history = store.queryHistory({ nowMs: Date.parse("2026-12-10T12:00:00Z"), days: 7 });
      const series = history.series[0]!;
      expect(series.mostRecentResetObserved).toBe(false);
      expect(series.mostRecentResetAtMs).toBe(nextReset - 7 * DAY_MS);
    } finally {
      store.close();
    }
  });
});

describe("Codex quota parsers", () => {
  it("parses Codex app-server rateLimits payload into normalized windows", () => {
    const snapshots = parseCodexRateLimits(
      {
        planType: "pro",
        primary: { usedPercent: 25, windowDurationMins: 300, resetsAt: 1_765_000_000 },
        secondary: { usedPercent: 80, windowDurationMins: 10080, resetsAt: 1_765_500_000 },
      },
      { email: "Me@Example.com", capturedAtMs: 1_764_990_000_000 },
    );
    expect(snapshots).toEqual([
      expect.objectContaining({
        provider: "codex",
        accountKey: "me@example.com",
        planLabel: "Pro",
        windowId: "five_hour",
        usedPct: 25,
        remainingPct: 75,
        resetsAtMs: 1_765_000_000_000,
      }),
      expect.objectContaining({
        provider: "codex",
        windowId: "weekly",
        usedPct: 80,
        remainingPct: 20,
        resetsAtMs: 1_765_500_000_000,
      }),
    ]);
  });

  it("passively scans Codex rollout JSONL token_count rate_limits events", async () => {
    const line = JSON.stringify({
      type: "event_msg",
      timestamp: "2026-12-10T08:00:00.000Z",
      payload: {
        type: "token_count",
        rate_limits: {
          plan_type: "plus",
          primary: { used_percent: 45, window_minutes: 300, resets_at: 1_796_900_000 },
          secondary: { used_percent: 60, window_minutes: 10080, resets_at: 1_797_400_000 },
        },
      },
    });
    expect(parseCodexRolloutRateLimitLine(line)).toHaveLength(2);

    const home = await NodeFS.mkdtemp(NodePath.join(NodeOS.tmpdir(), "token-tally-codex-rl-"));
    try {
      const sessionsDir = NodePath.join(home, ".codex", "sessions", "2026", "12", "10");
      await NodeFS.mkdir(sessionsDir, { recursive: true });
      await NodeFS.writeFile(NodePath.join(sessionsDir, "rollout-1.jsonl"), `${line}\n`);
      const scanned = await scanCodexRolloutRateLimits({
        environment: { HOME: home },
        home,
        sinceMs: Date.parse("2026-12-01T00:00:00Z"),
      });
      expect(scanned).toHaveLength(2);
      expect(scanned[0]?.source).toBe("passive");
    } finally {
      await NodeFS.rm(home, { recursive: true, force: true });
    }
  });
});

describe("createQuotaHistoryService fail-open", () => {
  it("preserves same-minute credit resets and ignores stale overwrites", () => {
    const store = new QuotaHistoryStore(":memory:");
    try {
      const t1 = Date.parse("2026-12-10T15:10:05Z");
      const tCredit = Date.parse("2026-12-10T15:10:15Z");
      const t2 = Date.parse("2026-12-10T15:10:30Z");
      const nextReset = Date.parse("2026-12-17T15:10:15Z");

      store.recordSnapshots([
        snap({ capturedAtMs: t1, usedPct: 96, remainingPct: 4, resetsAtMs: Date.parse("2026-12-15T00:00:00Z") }),
      ]);
      store.recordCreditRedemption({ provider: "codex", accountKey: "me@example.com", atMs: tCredit });
      store.recordSnapshots([
        snap({ capturedAtMs: t2, usedPct: 0, remainingPct: 100, resetsAtMs: nextReset }),
      ]);
      // Replay stale older snapshot after the reset — latest reading must stay 100%.
      store.recordSnapshots([
        snap({ capturedAtMs: t1, usedPct: 96, remainingPct: 4, resetsAtMs: Date.parse("2026-12-15T00:00:00Z") }),
      ]);

      const history = store.queryHistory({ nowMs: Date.parse("2026-12-10T16:00:00Z"), days: 7 });
      expect(QuotaHistoryOutput.safeParse(history).success).toBe(true);
      const series = history.series[0]!;
      expect(series.currentRemainingPct).toBe(100);
      expect(series.resets).toHaveLength(1);
      expect(series.resets[0]?.reason).toBe("credit_redeemed");
      expect(series.bars.some((b) => b.hasReset)).toBe(true);
    } finally {
      store.close();
    }
  });

  it("produces identical history and reset detection regardless of out-of-order snapshot arrival", () => {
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

  it("keeps passive Codex rollout history separate from email-less live CLI readings", () => {
    const store = new QuotaHistoryStore(":memory:");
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
      const passiveSnaps = parseCodexRolloutRateLimitLine(passiveLine);
      const cliSnaps = parseCodexRateLimits(
        {
          secondary: { usedPercent: 10, windowDurationMins: 10080, resetsAt: Math.floor(t2 / 1000) + 3600 },
        },
        { email: null, planType: "pro", capturedAtMs: t2 },
      );

      expect(passiveSnaps[0]?.accountKey).toBe("codex-passive");
      expect(cliSnaps[0]?.accountKey).toBe("codex-local");

      store.recordSnapshots([...passiveSnaps, ...cliSnaps]);
      const history = store.queryHistory({ nowMs: Date.parse("2026-12-10T10:30:00Z"), days: 7 });
      expect(history.series).toHaveLength(2);
      for (const s of history.series) {
        expect(s.resets).toHaveLength(0);
      }
      expect(history.series.map((s) => `${s.accountKey}:${s.accountLabel}`).sort()).toEqual([
        "codex-local:Codex",
        "codex-passive:Local history",
      ]);
    } finally {
      store.close();
    }
  });

  it("uses an elapsed resetsAtMs directly as estimated mostRecentResetAtMs", () => {
    const store = new QuotaHistoryStore(":memory:");
    try {
      const capturedAtMs = Date.parse("2026-12-10T10:00:00Z");
      const elapsedResetMs = Date.parse("2026-12-10T12:00:00Z");
      const nowMs = Date.parse("2026-12-10T14:00:00Z");
      store.recordSnapshots([
        snap({
          capturedAtMs,
          usedPct: 40,
          remainingPct: 60,
          resetsAtMs: elapsedResetMs,
          durationSeconds: 7 * 24 * 3600,
        }),
      ]);
      const history = store.queryHistory({ nowMs, days: 7 });
      const series = history.series[0]!;
      expect(series.mostRecentResetAtMs).toBe(elapsedResetMs);
      expect(series.mostRecentResetObserved).toBe(false);
      expect(series.nextResetAtMs).toBeNull();
    } finally {
      store.close();
    }
  });

  it("sanitizes invalid zero/epoch reset timestamps so RPC schema validation never fails", () => {
    const store = new QuotaHistoryStore(":memory:");
    try {
      const nowMs = Date.parse("2026-12-10T12:00:00Z");
      const codexSnaps = parseCodexRateLimitsPayload(
        {
          plan_type: "pro",
          primary: { used_percent: 50, window_minutes: 300, resets_at: 0 },
        },
        { accountKey: "me@example.com", capturedAtMs: nowMs - 1000, source: "cli" },
      );
      const claudeSnaps = claudeLimitsToSnapshots(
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

      store.recordSnapshots([...codexSnaps, ...claudeSnaps]);
      const history = store.queryHistory({ nowMs, days: 7 });
      const parsed = QuotaHistoryOutput.safeParse(history);
      expect(parsed.success).toBe(true);
      expect(history.series).toHaveLength(2);
      for (const s of history.series) {
        expect(s.mostRecentResetAtMs).toBeNull();
        expect(s.nextResetAtMs).toBeNull();
      }
    } finally {
      store.close();
    }
  });

  it("maps 30-day Codex windows separately from weekly", () => {
    expect(codexWindowMeta("secondary", 30 * 24 * 60)).toEqual({
      windowId: "30d",
      windowLabel: "30-day",
      durationSeconds: 30 * 24 * 3600,
    });
    expect(codexWindowMeta("secondary", 7 * 24 * 60)).toEqual({
      windowId: "weekly",
      windowLabel: "Weekly",
      durationSeconds: 7 * 24 * 3600,
    });
  });

  it("degrades fail-open when node:sqlite runtime module is unavailable", async () => {
    const errors: unknown[] = [];
    const service = createQuotaHistoryService({
      dbPath: ":memory:",
      enablePassiveCodexScan: false,
      loadSqlite: () => null,
      onStorageError: (err) => errors.push(err),
    });
    expect(service.available).toBe(false);
    expect(errors.length).toBeGreaterThan(0);
    const history = await service.getHistory({ days: 7 });
    expect(history.series).toEqual([]);
    expect(history.bucketHours).toBe(4);
    service.close();
  });

  it("degrades gracefully when SQLite cannot be opened at dbPath", async () => {
    const tmpDir = await NodeFS.mkdtemp(NodePath.join(NodeOS.tmpdir(), "token-tally-qfail-"));
    try {
      const blockingFile = NodePath.join(tmpDir, "not-a-dir");
      await NodeFS.writeFile(blockingFile, "block", "utf8");
      const errors: unknown[] = [];
      const service = createQuotaHistoryService({
        dbPath: NodePath.join(blockingFile, "quota-history.sqlite"),
        enablePassiveCodexScan: false,
        onStorageError: (err) => errors.push(err),
      });

      expect(service.available).toBe(false);
      expect(errors.length).toBeGreaterThan(0);
      expect(
        service.recordSnapshots([
          {
            provider: "claude",
            accountKey: "me@example.com",
            windowId: "weekly",
            windowLabel: "Weekly",
            capturedAtMs: Date.now(),
            usedPct: 20,
            remainingPct: 80,
            resetsAtMs: null,
            source: "oauth",
          },
        ]),
      ).toEqual({ recorded: 0, resetsDetected: 0 });
      const history = await service.getHistory({ days: 7 });
      expect(history.series).toEqual([]);
      service.close();
    } finally {
      await NodeFS.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it("idempotently migrates legacy claude weekly rows to seven_day on open and merges with new writes", async () => {
    const tmpDir = await NodeFS.mkdtemp(NodePath.join(NodeOS.tmpdir(), "token-tally-qmig-"));
    const dbPath = NodePath.join(tmpDir, "quota-history.sqlite");
    const t1 = Date.parse("2026-12-08T10:00:00Z");
    const tCollision = Date.parse("2026-12-08T14:00:00Z");
    const tCredit = Date.parse("2026-12-09T10:00:00Z");
    const tNew = Date.parse("2026-12-10T10:00:00Z");
    const nowMs = Date.parse("2026-12-10T12:00:00Z");

    try {
      // Seed a legacy DB with claude/weekly rows, a colliding seven_day row, and a credit_redeemed reset.
      const seedStore = new QuotaHistoryStore(dbPath);
      try {
        seedStore.recordSnapshots([
          snap({
            provider: "claude",
            accountKey: "dev@example.com",
            accountLabel: "dev@example.com",
            windowId: "weekly",
            windowLabel: "Weekly",
            capturedAtMs: t1,
            usedPct: 90,
            remainingPct: 10,
            resetsAtMs: Date.parse("2026-12-14T00:00:00Z"),
          }),
          // Older weekly row at the exact collision timestamp (should lose to existing seven_day row).
          snap({
            provider: "claude",
            accountKey: "dev@example.com",
            accountLabel: "dev@example.com",
            windowId: "weekly",
            windowLabel: "Weekly",
            capturedAtMs: tCollision,
            usedPct: 70,
            remainingPct: 30,
            resetsAtMs: Date.parse("2026-12-14T00:00:00Z"),
          }),
          // Existing seven_day row at tCollision (must be preserved).
          snap({
            provider: "claude",
            accountKey: "dev@example.com",
            accountLabel: "dev@example.com",
            windowId: "seven_day",
            windowLabel: "Weekly",
            capturedAtMs: tCollision,
            usedPct: 55,
            remainingPct: 45,
            resetsAtMs: Date.parse("2026-12-14T00:00:00Z"),
          }),
          snap({
            provider: "claude",
            accountKey: "dev@example.com",
            accountLabel: "dev@example.com",
            windowId: "weekly",
            windowLabel: "Weekly",
            capturedAtMs: tCredit,
            usedPct: 0,
            remainingPct: 100,
            resetsAtMs: Date.parse("2026-12-16T00:00:00Z"),
          }),
        ]);
        // Seed a legacy credit_redeemed reset row directly on weekly (without quota_credit_redemptions entry).
        const { DatabaseSync } = await import("node:sqlite");
        const rawDb = new DatabaseSync(dbPath);
        try {
          rawDb
            .prepare(
              `INSERT OR REPLACE INTO quota_resets (
                provider, account_key, window_id, detected_at_ms,
                previous_resets_at_ms, new_resets_at_ms,
                before_remaining_pct, after_remaining_pct, reason
              ) VALUES ('claude', 'dev@example.com', 'weekly', ?, ?, ?, 45, 100, 'credit_redeemed')`,
            )
            .run(tCredit, Date.parse("2026-12-14T00:00:00Z"), Date.parse("2026-12-16T00:00:00Z"));
        } finally {
          rawDb.close();
        }
      } finally {
        seedStore.close();
      }

      // Re-open store -> migration runs automatically.
      const migratedStore = new QuotaHistoryStore(dbPath);
      try {
        migratedStore.recordSnapshots([
          snap({
            provider: "claude",
            accountKey: "dev@example.com",
            accountLabel: "dev@example.com",
            windowId: "seven_day",
            windowLabel: "Weekly",
            capturedAtMs: tNew,
            usedPct: 25,
            remainingPct: 75,
            resetsAtMs: Date.parse("2026-12-16T00:00:00Z"),
          }),
        ]);

        const history = migratedStore.queryHistory({ nowMs, days: 7 });
        expect(history.series).toHaveLength(1);
        const series = history.series[0]!;
        expect(series.windowId).toBe("seven_day");
        expect(series.currentRemainingPct).toBe(75);
        expect(series.resets.some((r) => r.reason === "credit_redeemed" && r.detectedAtMs === tCredit)).toBe(true);

        // Verify raw table has zero leftover claude/weekly rows and preserved the seven_day collision row.
        const { DatabaseSync } = await import("node:sqlite");
        const verifyDb = new DatabaseSync(dbPath);
        try {
          const leftoverSnaps = verifyDb
            .prepare(`SELECT COUNT(*) AS n FROM quota_snapshots WHERE provider = 'claude' AND window_id = 'weekly'`)
            .get() as { n: number };
          const leftoverResets = verifyDb
            .prepare(`SELECT COUNT(*) AS n FROM quota_resets WHERE provider = 'claude' AND window_id = 'weekly'`)
            .get() as { n: number };
          const collisionRow = verifyDb
            .prepare(
              `SELECT remaining_pct FROM quota_snapshots
               WHERE provider = 'claude' AND account_key = 'dev@example.com' AND window_id = 'seven_day' AND captured_at_ms = ?`,
            )
            .get(tCollision) as { remaining_pct: number };
          expect(leftoverSnaps.n).toBe(0);
          expect(leftoverResets.n).toBe(0);
          expect(collisionRow.remaining_pct).toBe(45);
        } finally {
          verifyDb.close();
        }
      } finally {
        migratedStore.close();
      }

      // Opening a third time is a clean idempotent no-op.
      const reopened = new QuotaHistoryStore(dbPath);
      try {
        expect(reopened.queryHistory({ nowMs, days: 7 }).series).toHaveLength(1);
      } finally {
        reopened.close();
      }
    } finally {
      await NodeFS.rm(tmpDir, { recursive: true, force: true });
    }
  });
});
