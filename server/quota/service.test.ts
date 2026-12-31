import * as NodeFS from "node:fs/promises";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { QuotaHistoryOutput } from "../../shared/contracts/quota.js";
import { type Files, tempFolder, writeFiles } from "../files.fixtures.js";
import { codexInstance, paseoWithProviders } from "../instanceHomes.fixtures.js";
import { at, balancesOf, reading, reasonsOf, rolloutLine } from "./quota.fixtures.js";
import { createQuotaHistoryService, type QuotaHistoryServiceOptions } from "./service.js";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const ROLLOUT = "sessions/2026/12/20/rollout-a.jsonl";
const PENDING = { passiveScanPending: true };

let home: string;
let database: string;
let now: number;
beforeEach(async () => {
  home = await tempFolder({ taken: "a file where a folder should be" });
  database = join(home, "quota-history.sqlite");
  now = at("20T15:00");
});
const write = (files: Files) => writeFiles(home, files);

function start(options: QuotaHistoryServiceOptions = {}) {
  const service = createQuotaHistoryService({
    dbPath: database,
    home,
    environment: {},
    now: () => now,
    ...options,
  });
  onTestFinished(() => service.close());
  const historyOf = async (days = 30) =>
    QuotaHistoryOutput.parse(await service.getHistory({ days }));
  return Object.assign(service, {
    historyOf,
    async rollouts(days?: number) {
      const { series } = await historyOf(days);
      return balancesOf(series.find(({ accountKey }) => accountKey === "codex-passive"));
    },
  });
}

function withDatabase<Result>(use: (db: DatabaseSync) => Result) {
  const db = new DatabaseSync(database);
  try {
    return use(db);
  } finally {
    db.close();
  }
}
/** Makes the database refuse readings until the answer is called. */
function refuseReadings(when = "") {
  withDatabase((db) =>
    db.exec(`CREATE TRIGGER refuse BEFORE INSERT ON quota_snapshots ${when}
      BEGIN SELECT RAISE(ABORT, 'refused'); END`),
  );
  return () => withDatabase((db) => db.exec("DROP TRIGGER refuse"));
}

/** An early reset in the rollouts of the default home, which name no account. */
const passiveReset = (atMs: number) => {
  const passive = { accountKey: "codex-passive", source: "passive" } as const;
  return [
    reading({ ...passive, capturedAtMs: atMs - 90_000 }),
    reading({ ...passive, capturedAtMs: atMs, usedPct: 0 }),
  ];
};

it.each<[string, QuotaHistoryServiceOptions, number | null, string]>([
  ["takes a reset in the rollouts of an only home for a credit used", {}, 1, "credit_redeemed"],
  ["does not without reading rollouts", { enablePassiveCodexScan: false }, null, "rebound"],
  [
    "does not without knowing the homes",
    { paseo: { config: { get: () => Promise.reject(new Error("no config")) } } },
    null,
    "rebound",
  ],
])("%s", async (_name, options, homes, reason) => {
  const service = start({ paseo: paseoWithProviders({}), ...options });
  const atMs = now - MINUTE;
  service.recordSnapshots(passiveReset(atMs));
  await service.warmPassiveScan();
  service.recordCreditRedemption({ provider: "codex", accountKey: "me@example.com", atMs });
  const { codexAccountCount, series } = await service.historyOf();
  expect(codexAccountCount).toBe(homes);
  expect(reasonsOf(series[0])).toEqual([reason]);
});

it("does not once a second home is configured after the last scan", async () => {
  const providers: Record<string, unknown> = {};
  const service = start({ paseo: paseoWithProviders(providers, { work: join(home, "work") }) });
  const atMs = now - MINUTE;
  service.recordSnapshots(passiveReset(atMs));
  await service.warmPassiveScan();
  expect((await service.historyOf()).codexAccountCount).toBe(1);
  providers["work"] = codexInstance({ codexHome: { mode: "managed" } });
  expect((await service.historyOf()).codexAccountCount).toBe(2);
  service.recordCreditRedemption({ provider: "codex", accountKey: "work@example.com", atMs });
  expect(reasonsOf((await service.historyOf()).series[0])).toEqual(["rebound"]);
});

it("answers without history where there is no SQLite", async () => {
  const service = start({ loadSqlite: () => null, onStorageError() {} });
  expect(service.available).toBe(false);
  expect((await service.historyOf()).series).toEqual([]);
});

it("goes on without a database it cannot open, and tries again after 30 s", async () => {
  database = join(home, "taken/nested/quota.sqlite");
  const onStorageError = vi.fn();
  const service = start({ onStorageError });
  expect(service.available).toBe(false);
  expect(service.recordSnapshots([reading()])).toEqual({ recorded: 0, resetsDetected: 0 });
  await NodeFS.rm(join(home, "taken"));
  now += 29_999;
  expect(service.available).toBe(false);
  expect(onStorageError).toHaveBeenCalledOnce();
  now += 1;
  expect(service.available).toBe(true);
});

it("answers without history, and says why, once its readings are gone", async () => {
  const onStorageError = vi.fn();
  const service = start({ enablePassiveCodexScan: false, onStorageError });
  service.recordSnapshots([reading()]);
  withDatabase((db) => db.exec("DROP TABLE quota_snapshots"));
  expect((await service.historyOf()).series).toEqual([]);
  expect(onStorageError).toHaveBeenCalled();
});

it("stores a reading once, and drops those older than the days to keep", () => {
  const service = start({ enablePassiveCodexScan: false, getRetentionDays: () => 1 });
  const latest = () => reading({ capturedAtMs: now, resetsAtMs: at("26T00:00") });
  for (let hour = 0; hour < 30; hour += 1) {
    now += HOUR;
    expect(service.recordSnapshots([latest()]).recorded).toBe(1);
  }
  const stored = withDatabase((db) =>
    db.prepare("SELECT min(captured_at_ms) AS first, count(*) AS count FROM quota_snapshots").get(),
  );
  expect(stored).toEqual({ first: now - DAY, count: 25 });
  expect(service.recordSnapshots([latest()])).toEqual({ recorded: 0, resetsDetected: 0 });
});

it("answers what it has while it reads new rollouts", async () => {
  await write({ [`.codex/${ROLLOUT}`]: [rolloutLine(now - 40 * MINUTE, 44)] });
  const service = start();
  service.recordSnapshots([reading({ capturedAtMs: now - HOUR })]);
  expect(await service.historyOf()).toMatchObject({
    ...PENDING,
    series: [{ accountKey: "me@example.com" }],
  });
  await service.warmPassiveScan();
  expect(await service.historyOf()).not.toHaveProperty("passiveScanPending");
  expect(await service.rollouts()).toEqual([56]);
});

it("reads a rollout again that it could not store, and one for older days", async () => {
  // A session that goes on stays in the folder of the day it began.
  await write({
    ".codex/sessions/2025/01/05/rollout-resumed.jsonl": [
      rolloutLine(now - 45 * DAY, 70),
      rolloutLine(now - HOUR, 30),
    ],
  });
  const service = start({ onStorageError() {} });
  const accept = refuseReadings();
  expect(await service.rollouts()).toEqual([]);
  accept();
  now += 20_000;
  expect(await service.rollouts()).toEqual([70]);
  await service.warmPassiveScan(90);
  expect(await service.rollouts(90)).toEqual([30, 70]);
});

describe("while other history is stored", () => {
  const claude = () => reading({ provider: "claude", capturedAtMs: now - MINUTE });
  beforeEach(() =>
    write({
      [`.codex/${ROLLOUT}`]: [
        rolloutLine(now - 3 * DAY, 80),
        rolloutLine(now - 6 * HOUR, 50),
        rolloutLine(now - 30 * MINUTE, 25),
      ],
    }),
  );

  it("waits before it reads rollouts again that it could not store", async () => {
    const onStorageError = vi.fn();
    const service = start({ onStorageError });
    service.recordSnapshots([claude()]);
    const accept = refuseReadings("WHEN NEW.provider = 'codex'");
    expect(await service.historyOf()).toMatchObject(PENDING);
    await vi.waitFor(() => expect(onStorageError).toHaveBeenCalledOnce());
    for (let polls = 0; polls < 5; polls += 1) {
      now += 350;
      expect(await service.historyOf()).not.toHaveProperty("passiveScanPending");
    }
    expect(onStorageError).toHaveBeenCalledOnce();
    accept();
    now += 20_000;
    expect(await service.historyOf()).toMatchObject(PENDING);
    await service.warmPassiveScan();
    expect(await service.rollouts()).toEqual([20, 50, 75]);
  });

  it("follows the days to keep while it reads, and reads dropped ones again", async () => {
    let days = 90;
    const service = start({ getRetentionDays: () => days });
    service.recordSnapshots([claude()]);
    expect(await service.historyOf()).toMatchObject(PENDING);
    days = 1;
    await service.warmPassiveScan();
    expect(await service.rollouts()).toEqual([50, 75]);
    days = 90;
    now += 6 * MINUTE;
    await service.historyOf();
    await service.warmPassiveScan();
    expect(await service.rollouts()).toEqual([20, 50, 75]);
  });

  it("stores nothing it was still reading when the user turned that off", async () => {
    let isOn = true;
    const service = start({ isPassiveCodexScanEnabled: () => isOn, getRetentionDays: () => 1 });
    service.recordSnapshots([claude()]);
    expect(await service.historyOf()).toMatchObject(PENDING);
    isOn = false;
    await vi.waitFor(async () =>
      expect(await service.historyOf()).not.toHaveProperty("passiveScanPending"),
    );
    expect(await service.rollouts()).toEqual([]);
    isOn = true;
    await service.warmPassiveScan(7);
    expect(await service.rollouts()).toEqual([50, 75]);
  });
});

it("keeps the rollouts of each Codex home apart, and reads a linked folder once", async () => {
  await write({
    [`.codex/${ROLLOUT}`]: [rolloutLine(now - HOUR, 10)],
    [`managed/${ROLLOUT}`]: [rolloutLine(now - HOUR, 70)],
    "linked/.keep": "",
  });
  const [managed, linked] = [join(home, "managed"), join(home, "linked")];
  await NodeFS.symlink(join(home, ".codex/sessions"), join(linked, "sessions"), "junction");
  const providers = {
    work: codexInstance({ codexHome: { mode: "managed" } }),
    linked: codexInstance({ codexHome: { mode: "custom", path: linked } }),
  };
  const { series } = await start({
    paseo: paseoWithProviders(providers, { work: managed }),
  }).historyOf();
  expect(
    series
      .map((one) => [
        one.accountKey.replace(/:[0-9a-f]{12}$/, ":<home>"),
        one.accountLabel,
        one.currentRemainingPct,
      ])
      .sort(),
  ).toEqual([
    ["codex-passive", "Local history", 90],
    ["codex-passive:<home>", "Local history · work", 30],
  ]);
});
