import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import { beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import contribute from "../../index.server.js";
import { HISTORY_SETTINGS_ID } from "../../shared/historySettings.js";
import { DEFAULT_LIMITS_SETTINGS, LIMITS_SETTINGS_ID } from "../../shared/limitsSettings.js";
import { getQuotaHistory } from "../../shared/quotaHistory.js";
import { tempFolder } from "../files.fixtures.js";
import { QuotaHistoryStore } from "../quota/historyStore.js";
import { reading, rolloutLine } from "../quota/quota.fixtures.js";
import { defaultQuotaHistoryDbPath } from "../quota/service.js";
import { type HistorySettingsRead, retainSinceMs } from "./retention.js";

const DAY = 86_400_000;
const invalid = { status: "invalid", error: "broken JSON" } as const;
const keepDays = (retentionDays: number | null) =>
  ({ status: "ready", values: { retentionDays } }) as const;

it.each<[string, () => Promise<HistorySettingsRead>, number]>([
  ["the days of the setting and two more", async () => keepDays(30), 32],
  ["everything without a limit", async () => keepDays(null), 0],
  ["everything while the setting is invalid", async () => invalid, 0],
  ["everything while it cannot be read", () => Promise.reject(new Error("disk")), 0],
])("keeps %s", async (_, read, days) => {
  const now = Date.UTC(2026, 11, 20, 12);
  expect(await retainSinceMs(now, read)).toBe(days && now - days * DAY);
});

describe("the plugin", () => {
  let dataDir: string;
  let database: string;
  beforeEach(async () => {
    // A rollout to read, as reading one stores its limits and drops old ones.
    const home = await tempFolder({
      ".codex/sessions/2026/12/20/rollout-boot.jsonl": [rolloutLine(Date.now() - 3_600_000, 25)],
    });
    dataDir = join(home, ".paseo/plugin-data/token-tally");
    vi.stubEnv("PASEO_HOME", join(home, ".paseo"));
    vi.stubEnv("CODEX_HOME", join(home, ".codex"));
    onTestFinished(() => void vi.unstubAllEnvs());
    database = defaultQuotaHistoryDbPath(process.env, home);
  });

  function saveReading(capturedAtMs: number) {
    const store = new QuotaHistoryStore(database);
    store.recordSnapshots([reading({ capturedAtMs })]);
    store.close();
  }

  function savedReadings() {
    const db = new DatabaseSync(database);
    const saved = db
      .prepare("SELECT 1 FROM quota_snapshots WHERE account_key = 'me@example.com'")
      .all();
    db.close();
    return saved.length;
  }

  /** Starts the plugin until the test ends, with files of settings the test reads and changes. */
  function start(files: Readonly<Record<string, () => Promise<unknown>>>) {
    const listeners = new Map<string, (state: unknown) => void>();
    const handlers = new Map<string, (input: object, context: object) => Promise<unknown>>();
    const defaults: typeof files = {
      [LIMITS_SETTINGS_ID]: async () => ({ status: "ready", values: DEFAULT_LIMITS_SETTINGS }),
    };
    const prices = { status: "ready", values: { priceOverrides: {}, modelAliases: {} } };
    const server = {
      dataDir,
      registerSettings: ({ id }: { id: string }) => ({
        read: files[id] ?? defaults[id] ?? (async () => prices),
        subscribe(listener: (state: unknown) => void) {
          listeners.set(id, listener);
          return () => listeners.delete(id);
        },
      }),
      registerUsageSource() {},
      addHook: () => () => {},
      handle: ({ name }: { name: string }, handler: never) => handlers.set(name, handler),
    };
    onTestFinished(contribute(server as unknown as PluginServerContext));
    return {
      change: (id: string, state: unknown) => listeners.get(id)?.(state),
      readHistory: () => handlers.get(getQuotaHistory.name)!({ days: 30 }, {}),
    };
  }

  it("shows no history until it can read that the user wants it", async () => {
    saveReading(Date.now() - 60_000);
    const { change, readHistory } = start({
      [HISTORY_SETTINGS_ID]: async () => keepDays(null),
      [LIMITS_SETTINGS_ID]: () => Promise.reject(new Error("unreadable")),
    });
    const values = { ...DEFAULT_LIMITS_SETTINGS, passiveCodexScan: false };
    expect(await readHistory()).toMatchObject({ series: [] });
    change(LIMITS_SETTINGS_ID, {
      status: "ready",
      values: { ...values, quotaHistoryEnabled: false },
    });
    change(LIMITS_SETTINGS_ID, invalid);
    expect(await readHistory()).toMatchObject({ series: [] });
    change(LIMITS_SETTINGS_ID, { status: "ready", values });
    expect(await readHistory()).toMatchObject({ series: [{ accountKey: "me@example.com" }] });
  });

  it.each<[string, HistorySettingsRead, HistorySettingsRead[], number]>([
    ["keeps old limits while the setting is invalid", invalid, [], 1],
    ["keeps old limits where no days are set", keepDays(null), [], 1],
    ["keeps old limits if the days were lifted meanwhile", keepDays(30), [keepDays(null)], 1],
    ["keeps old limits if the days turned invalid", keepDays(30), [keepDays(30), invalid], 1],
    ["drops limits older than the days it has read", keepDays(30), [], 0],
  ])("%s", async (_, read, changes, kept) => {
    saveReading(Date.now() - 120 * DAY);
    let answer!: (state: HistorySettingsRead) => void;
    const setting = new Promise<HistorySettingsRead>((resolve) => (answer = resolve));
    const { change, readHistory } = start({ [HISTORY_SETTINGS_ID]: () => setting });
    const early = readHistory();
    for (const state of changes) change(HISTORY_SETTINGS_ID, state);
    answer(read);
    await early;
    await readHistory();
    expect(savedReadings()).toBe(kept);
  });
});
