import * as NodeFS from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { DatabaseSync } from "node:sqlite";

import type { PluginServerContext } from "@getpaseo/plugin/server";
import { afterEach, describe, expect, it } from "vitest";

import contribute from "../../index.server.js";
import { HISTORY_SETTINGS_ID } from "../../shared/historySettings.js";
import { DEFAULT_LIMITS_SETTINGS, LIMITS_SETTINGS_ID, type LimitsSettings } from "../../shared/limitsSettings.js";
import { getQuotaHistory } from "../../shared/quotaHistory.js";
import { QuotaHistoryStore } from "../quota/historyStore.js";
import { defaultQuotaHistoryDbPath } from "../quota/service.js";
import { retainSinceMs, type HistorySettingsRead } from "./retention.js";

const DAY_MS = 24 * 60 * 60 * 1000;
const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await NodeFS.mkdtemp(NodePath.join(NodeOS.tmpdir(), "token-tally-retention-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await NodeFS.rm(dir, { recursive: true, force: true });
  }
});

describe("retainSinceMs", () => {
  const nowMs = Date.UTC(2026, 11, 20, 12, 0, 0);

  it("drops nothing when history settings are invalid, rejected, or unlimited", async () => {
    expect(
      await retainSinceMs(nowMs, async () => ({ status: "invalid", error: "corrupt JSON" })),
    ).toBe(0);
    expect(
      await retainSinceMs(nowMs, async () => {
        throw new Error("disk error");
      }),
    ).toBe(0);
    expect(
      await retainSinceMs(nowMs, async () => ({ status: "ready", values: { retentionDays: null } })),
    ).toBe(0);
  });

  it("computes cutoff with safety margin when retentionDays is ready", async () => {
    expect(
      await retainSinceMs(nowMs, async () => ({ status: "ready", values: { retentionDays: 30 } })),
    ).toBe(nowMs - 32 * DAY_MS);
  });
});

type LimitsRead = { status: "ready"; values: LimitsSettings } | { status: "invalid"; error: string };

interface FakeServerHarness {
  readonly server: PluginServerContext;
  readonly emitLimits: (state: LimitsRead) => void;
  readonly emitHistory: (state: HistorySettingsRead) => void;
  readonly callGetQuotaHistory: (input?: Record<string, unknown>) => Promise<unknown>;
}

function createFakeServer(options: {
  readonly dataDir: string;
  readonly readHistory: () => Promise<HistorySettingsRead>;
  readonly readLimits?: () => Promise<LimitsRead>;
}): FakeServerHarness {
  let historyListener: ((state: HistorySettingsRead) => void) | null = null;
  let limitsListener: ((state: LimitsRead) => void) | null = null;
  const rpcHandlers = new Map<string, (input: unknown, ctx: unknown) => unknown>();

  const server = {
    dataDir: options.dataDir,
    registerSettings(def: { readonly id: string }) {
      if (def.id === HISTORY_SETTINGS_ID) {
        return {
          read: options.readHistory,
          subscribe(listener: (state: HistorySettingsRead) => void) {
            historyListener = listener;
            return () => {
              historyListener = null;
            };
          },
        };
      }
      if (def.id === LIMITS_SETTINGS_ID) {
        return {
          read: options.readLimits ?? (async () => ({ status: "ready", values: DEFAULT_LIMITS_SETTINGS })),
          subscribe(listener: (state: LimitsRead) => void) {
            limitsListener = listener;
            return () => {
              limitsListener = null;
            };
          },
        };
      }
      return {
        read: async () => ({
          status: "ready" as const,
          values: { priceOverrides: {}, modelAliases: {} },
        }),
        subscribe: () => () => {},
      };
    },
    registerUsageSource() {},
    addHook() {
      return () => {};
    },
    handle(def: { readonly name: string }, handler: (input: unknown, ctx: unknown) => unknown) {
      rpcHandlers.set(def.name, handler);
    },
  } as unknown as PluginServerContext;

  return {
    server,
    emitLimits(state) {
      limitsListener?.(state);
    },
    emitHistory(state) {
      historyListener?.(state);
    },
    async callGetQuotaHistory(input = {}) {
      const handler = rpcHandlers.get(getQuotaHistory.name);
      if (!handler) throw new Error("getQuotaHistory handler not registered");
      return await handler(input, { paseo: undefined });
    },
  };
}

function seedOldSnapshot(dbPath: string, capturedAtMs: number): void {
  const store = new QuotaHistoryStore(dbPath);
  try {
    store.recordSnapshots([
      {
        provider: "claude",
        accountKey: "acct@example.com",
        accountLabel: "acct@example.com",
        planLabel: "Max",
        windowId: "seven_day",
        windowLabel: "Weekly",
        durationSeconds: 7 * 24 * 3600,
        capturedAtMs,
        usedPct: 40,
        remainingPct: 60,
        resetsAtMs: capturedAtMs + 24 * 3600 * 1000,
        source: "oauth",
      },
    ]);
  } finally {
    store.close();
  }
}

describe("index.server.ts retention fail-safe", () => {
  it("keeps history off until limits settings can be read, including after an opt-out", async () => {
    const dataDir = await makeTempDir();
    const previous = process.env.PASEO_HOME;
    process.env.PASEO_HOME = dataDir;
    try {
      seedOldSnapshot(defaultQuotaHistoryDbPath(process.env, dataDir), Date.now() - 60_000);
      const harness = createFakeServer({
        dataDir,
        readHistory: async () => ({ status: "ready", values: { retentionDays: null } }),
        readLimits: async () => { throw new Error("unreadable"); },
      });
      const dispose = contribute(harness.server);
      try {
        const values = { ...DEFAULT_LIMITS_SETTINGS, passiveCodexScan: false };
        expect(await harness.callGetQuotaHistory()).toMatchObject({ series: [] });
        harness.emitLimits({ status: "ready", values: { ...values, quotaHistoryEnabled: false } });
        harness.emitLimits({ status: "invalid", error: "broken limits.json" });
        expect(await harness.callGetQuotaHistory()).toMatchObject({ series: [] });
        harness.emitLimits({ status: "ready", values });
        expect(await harness.callGetQuotaHistory()).toMatchObject({
          series: [{ accountKey: "acct@example.com" }],
        });
      } finally {
        dispose();
      }
    } finally {
      if (previous === undefined) delete process.env.PASEO_HOME;
      else process.env.PASEO_HOME = previous;
    }
  });

  it("preserves >90d SQLite quota history when history settings are invalid, slow-unlimited, or turn invalid later", async () => {
    const tempHome = await makeTempDir();
    const paseoHomeDir = NodePath.join(tempHome, ".paseo");
    const dataDir = NodePath.join(paseoHomeDir, "plugin-data", "token-tally");
    const codexHomeDir = NodePath.join(tempHome, ".codex");
    const prevPaseoHome = process.env.PASEO_HOME;
    const prevCodexHome = process.env.CODEX_HOME;
    process.env.PASEO_HOME = paseoHomeDir;
    process.env.CODEX_HOME = codexHomeDir;
    const dbPath = defaultQuotaHistoryDbPath(process.env, tempHome);
    const oldCapturedAtMs = Date.now() - 120 * DAY_MS;

    // Place a rollout entry in isolated CODEX_HOME so boot warmPassiveScan exercises commit/prune.
    const recentTs = Date.now() - 60 * 60 * 1000;
    const sessionsDir = NodePath.join(codexHomeDir, "sessions", "2026", "12", "20");
    await NodeFS.mkdir(sessionsDir, { recursive: true });
    await NodeFS.writeFile(
      NodePath.join(sessionsDir, "rollout-boot.jsonl"),
      `${JSON.stringify({
        timestamp: new Date(recentTs).toISOString(),
        type: "event_msg",
        payload: {
          type: "token_count",
          rate_limits: {
            plan_type: "pro",
            secondary: {
              used_percent: 25,
              window_minutes: 10080,
              resets_at: Math.floor(recentTs / 1000) + 3600,
            },
          },
        },
      })}\n`,
    );

    const hasOldSnapshot = () => {
      const db = new DatabaseSync(dbPath);
      try {
        const row = db
          .prepare("SELECT COUNT(*) AS count FROM quota_snapshots WHERE account_key = ?")
          .get("acct@example.com") as { count: number };
        return row.count;
      } finally {
        db.close();
      }
    };

    try {
      // 1. Invalid history settings on boot must never prune >90d history (even after warmPassiveScan).
      seedOldSnapshot(dbPath, oldCapturedAtMs);
      expect(hasOldSnapshot()).toBe(1);

      const invalidHarness = createFakeServer({
        dataDir,
        readHistory: async () => ({ status: "invalid", error: "broken history.json" }),
      });
      const disposeInvalid = contribute(invalidHarness.server);
      try {
        await new Promise((resolve) => setTimeout(resolve, 60));
        await invalidHarness.callGetQuotaHistory({ days: 30 });
      } finally {
        disposeInvalid();
      }
      expect(hasOldSnapshot()).toBe(1);

      // 2. Slow unlimited read + later invalid subscription update must preserve history.
      let resolveSlowHistory!: (state: HistorySettingsRead) => void;
      const slowHarness = createFakeServer({
        dataDir,
        readHistory: () =>
          new Promise<HistorySettingsRead>((resolve) => {
            resolveSlowHistory = resolve;
          }),
      });
      const disposeSlow = contribute(slowHarness.server);
      try {
        const pendingHistory = slowHarness.callGetQuotaHistory({ days: 30 });
        resolveSlowHistory({ status: "ready", values: { retentionDays: null } });
        await pendingHistory;
        expect(hasOldSnapshot()).toBe(1);

        slowHarness.emitHistory({ status: "invalid", error: "edited to invalid" });
        await slowHarness.callGetQuotaHistory({ days: 30 });
        expect(hasOldSnapshot()).toBe(1);
      } finally {
        disposeSlow();
      }

      // 3. Valid finite retentionDays still prunes older rows as configured.
      const finiteHarness = createFakeServer({
        dataDir,
        readHistory: async () => ({ status: "ready", values: { retentionDays: 30 } }),
      });
      const disposeFinite = contribute(finiteHarness.server);
      try {
        await finiteHarness.callGetQuotaHistory({ days: 30 });
      } finally {
        disposeFinite();
      }
      expect(hasOldSnapshot()).toBe(0);
    } finally {
      if (prevPaseoHome === undefined) delete process.env.PASEO_HOME;
      else process.env.PASEO_HOME = prevPaseoHome;
      if (prevCodexHome === undefined) delete process.env.CODEX_HOME;
      else process.env.CODEX_HOME = prevCodexHome;
    }
  });
});
