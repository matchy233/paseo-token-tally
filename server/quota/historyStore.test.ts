import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, it, onTestFinished, vi } from "vitest";
import type { QuotaSnapshotInput } from "../../shared/contracts/quota.js";
import { tempFolder } from "../files.fixtures.js";
import { QuotaHistoryStore } from "./historyStore.js";
import { at, balancesOf, reading, reasonsOf } from "./quota.fixtures.js";

const HOUR = 3_600_000;
const WEEK = 7 * 24 * 3600;

function openStore(path = ":memory:") {
  const store = new QuotaHistoryStore(path);
  onTestFinished(() => store.close());
  return store;
}

/** A store that opens the database of an earlier one with these readings, as `change` left it. */
function savedStore(readings: QuotaSnapshotInput[], change = "") {
  const db = new DatabaseSync(":memory:");
  onTestFinished(() => db.close());
  new QuotaHistoryStore({ db }).recordSnapshots(readings);
  db.exec(change);
  return new QuotaHistoryStore({ db });
}

it.each<[string, Partial<QuotaSnapshotInput>, [string, number, string][], string[]]>([
  [
    "a reset on time from an early one",
    {},
    [
      ["10T10:00", 80, "10T12:00"],
      ["10T13:00", 0, "17T12:00"],
      ["15T12:00", 0, "22T12:00"],
    ],
    ["scheduled", "rebound"],
  ],
  [
    "a reset half a minute before its time from an early one",
    { provider: "antigravity", windowId: "gemini-weekly" },
    [
      ["10T11:00", 90, "10T12:00"],
      ["10T11:59:30", 0, "17T12:00"],
      ["15T12:00", 0, "22T12:00"],
    ],
    ["scheduled", "rebound"],
  ],
  [
    "an early reset by the limit it brings back",
    { provider: "claude", windowId: "seven_day", source: "oauth" },
    [
      ["14T10:00", 75, "18T10:00"],
      ["15T10:00", 0, "22T10:00"],
    ],
    ["rebound"],
  ],
])("tells %s", (_, account, readings, reasons) => {
  const store = openStore();
  const { resetsDetected } = store.recordSnapshots([
    reading({ provider: "codex", accountKey: "other@example.com" }),
    ...readings.map(([time, usedPct, resets]) =>
      reading({ ...account, capturedAtMs: at(time), usedPct, resetsAtMs: at(resets) }),
    ),
  ]);
  const all = store.queryHistory({ nowMs: at("20T18:00"), days: 30 }).series;
  const series = all.find(({ accountKey }) => accountKey === "me@example.com")!;
  expect(reasonsOf(series)).toEqual(reasons);
  expect(resetsDetected).toBe(reasons.length);
  const { provider } = series;
  expect(store.queryHistory({ nowMs: at("20T18:00"), days: 30, provider }).series).toEqual(
    all.filter((other) => other.provider === provider),
  );
});

it("finds the same resets reading by reading, all at once and with a late one", () => {
  const start = at("15T00:00");
  const sample = (hour: number, usedPct: number, resetHour: number) =>
    reading({
      capturedAtMs: start + hour * HOUR,
      usedPct,
      resetsAtMs: start + resetHour * HOUR,
    });
  const samples = [
    sample(0, 30, 5),
    sample(2, 80, 5),
    sample(6, 5, 11),
    sample(8, 60, 11),
    sample(9, 0, 14),
  ];
  const late = sample(3, 95, 5);
  const resetsOf = (...writes: QuotaSnapshotInput[][]) => {
    const store = openStore();
    for (const readings of writes) store.recordSnapshots(readings);
    return store.queryHistory({ nowMs: start + 12 * HOUR, days: 1 }).series[0]!.resets;
  };
  const resets = resetsOf(samples);
  expect(resets.map(({ reason }) => reason)).toEqual(["scheduled", "rebound"]);
  expect(resetsOf(...samples.map((one) => [one]))).toEqual(resets);
  const withLate = resetsOf([...samples.slice(0, 2), late, ...samples.slice(2)]);
  expect(resetsOf(samples, [late])).toEqual(withLate);
  expect(resetsOf(...samples.map((one) => [one]), [late])).toEqual(withLate);
});

it("tells a credit used within a minute, in whatever order the readings arrive", () => {
  const used = { "05": 0, "15": 96, "30": 0 };
  const historyOf = (...seconds: (keyof typeof used)[]) => {
    const store = openStore();
    const atMs = at("10T15:10:20");
    store.recordCreditRedemption({ provider: "codex", accountKey: "me@example.com", atMs });
    for (const second of seconds) {
      const capturedAtMs = at(`10T15:10:${second}`);
      store.recordSnapshots([reading({ capturedAtMs, usedPct: used[second], resetsAtMs: null })]);
    }
    return store.queryHistory({ nowMs: at("10T16:00"), days: 7 }).series[0]!;
  };
  const inOrder = historyOf("05", "15", "30");
  expect(inOrder.currentRemainingPct).toBe(100);
  expect(reasonsOf(inOrder)).toEqual(["credit_redeemed"]);
  expect(historyOf("05", "30", "15")).toEqual(inOrder);
});

it("tells a credit used elsewhere from one that expired by how many are left", () => {
  const store = openStore();
  const creditsLeft = (availableCount: number, time: string) => {
    const credit = {
      creditId: null,
      label: "Codex reset",
      description: "Resets",
      availableCount,
      expiresAt: "2026-12-16T11:00:00Z",
    };
    const options = availableCount === 0 ? [] : [credit];
    const balance = {
      provider: "codex",
      email: "me@example.com",
      availableCount,
      options,
    } as const;
    return store.observeResetCreditBalances([balance], at(time));
  };
  const record = (time: string, usedPct: number, resets: string) => {
    const passive = { accountKey: "codex-passive", source: "passive" } as const;
    store.recordSnapshots([
      reading({ ...passive, capturedAtMs: at(time), usedPct, resetsAtMs: at(resets) }),
    ]);
  };
  const reasons = () => reasonsOf(store.queryHistory({ nowMs: at("16T13:00"), days: 7 }).series[0]);
  creditsLeft(2, "15T10:00");
  record("15T10:05", 95, "20T10:00");
  record("15T10:12", 0, "22T10:00");
  expect(reasons()).toEqual(["rebound"]);
  expect(creditsLeft(1, "15T10:30")).toBe(1);
  expect(reasons()).toEqual(["credit_redeemed"]);
  record("16T11:50", 0, "23T11:50");
  expect(creditsLeft(0, "16T12:00")).toBe(0);
  expect(reasons()).toEqual(["credit_redeemed", "rebound"]);
});

it.each(["codex-passive:abcd", "other@example.com"])(
  "does not take a credit for one used in the default home where there is also %s",
  (accountKey) => {
    const store = openStore();
    const atMs = at("02T12:59");
    const passive = { accountKey: "codex-passive", source: "passive" } as const;
    store.recordSnapshots([
      reading({ ...passive, capturedAtMs: atMs - 90_000 }),
      reading({ ...passive, capturedAtMs: atMs, usedPct: 0 }),
      reading({ accountKey, capturedAtMs: atMs }),
    ]);
    store.recordCreditRedemption({ provider: "codex", accountKey: "me@example.com", atMs });
    const { series } = store.queryHistory({ nowMs: at("02T13:00") });
    expect(reasonsOf(series.find((one) => one.accountKey === "codex-passive"))).toEqual([
      "rebound",
    ]);
  },
);

it("stores a credit and the resets it changes together or not at all", () => {
  const db = new DatabaseSync(":memory:");
  onTestFinished(() => db.close());
  const store = new QuotaHistoryStore({ db, ownsDb: false });
  const atMs = at("15T10:30");
  const claude = { provider: "claude", accountKey: "alice@example.com" } as const;
  store.recordSnapshots([
    reading({ ...claude, capturedAtMs: at("15T10:00"), usedPct: 90, resetsAtMs: at("15T14:00") }),
    reading({ ...claude, capturedAtMs: atMs, usedPct: 0, resetsAtMs: at("15T15:30") }),
  ]);
  const redeem = () => store.recordCreditRedemption({ ...claude, atMs });
  const reasons = () => reasonsOf(store.queryHistory({ nowMs: at("15T11:00"), days: 1 }).series[0]);
  db.exec(`CREATE TRIGGER refuse BEFORE INSERT ON quota_resets
    BEGIN SELECT RAISE(ABORT, 'refused'); END`);
  expect(redeem).toThrow("refused");
  expect(reasons()).toEqual(["rebound"]);
  db.exec("DROP TRIGGER refuse");
  expect(reasons()).toEqual(["rebound"]);
  redeem();
  expect(reasons()).toEqual(["credit_redeemed"]);
});

it("moves weekly readings of Claude to the name it uses now, but not over one it has", () => {
  const claude = (windowId: string, time: string, usedPct: number) =>
    reading({ provider: "claude", windowId, capturedAtMs: at(time), usedPct });
  const store = savedStore([
    claude("weekly", "08T14:00", 70),
    claude("seven_day", "08T14:00", 55),
    claude("weekly", "09T10:00", 0),
  ]);
  const { series } = store.queryHistory({ nowMs: at("10T12:00"), days: 7 });
  expect(series.map(({ windowId }) => windowId)).toEqual(["seven_day"]);
  expect(balancesOf(series[0])).toEqual([45, 100]);
});

it("corrects early resets that an older version stored as scheduled", () => {
  const store = savedStore(
    [
      reading({ capturedAtMs: at("10T10:00"), usedPct: 80, resetsAtMs: at("15T10:00") }),
      reading({ capturedAtMs: at("12T10:00"), usedPct: 0, resetsAtMs: at("19T10:00") }),
    ],
    "UPDATE quota_resets SET reason = 'scheduled'",
  );
  const { series } = store.queryHistory({ nowMs: at("20T18:00"), days: 30 });
  expect(reasonsOf(series[0])).toEqual(["rebound"]);
});

it.each([
  [1, 1],
  [7, 4],
  [30, 12],
])("divides %i days into bars of %i h", (days, hours) => {
  const store = openStore();
  const nowMs = at("20T18:00");
  store.recordSnapshots([reading({ capturedAtMs: nowMs - HOUR })]);
  const { bucketHours, series } = store.queryHistory({ nowMs, days });
  expect(bucketHours).toBe(hours);
  expect(series[0]!.bars).toHaveLength((days * 24) / hours);
});

it("divides a short limit into bars of some minutes", () => {
  const store = openStore();
  const session = {
    windowId: "five_hour",
    durationSeconds: 5 * 3600,
    resetsAtMs: at("20T18:00"),
  };
  store.recordSnapshots([
    reading({ ...session, capturedAtMs: at("20T14:05"), usedPct: 10 }),
    reading({ ...session, capturedAtMs: at("20T14:15"), usedPct: 22 }),
  ]);
  const history = store.queryHistory({ nowMs: at("20T15:00"), days: 1, bucketMinutes: 10 });
  expect(history).toMatchObject({ bucketMinutes: 10, bucketHours: 1 });
  const { bars } = history.series[0]!;
  expect(bars).toHaveLength(144);
  const observed = bars.filter(({ remainingPct }) => remainingPct !== null);
  expect(observed.map((bar) => [bar.bucketStartMs, bar.remainingPct])).toEqual([
    [at("20T14:00"), 90],
    [at("20T14:10"), 78],
  ]);
});

it.each<[string, number | null, string | null, string]>([
  ["when it was due, if that is over", WEEK, "10T12:00", "10T12:00"],
  ["when its period began", WEEK, "09T00:00", "16T00:00"],
  ["unknown if its period has not begun", WEEK, null, "18T00:00"],
  ["unknown if it has no fixed length", null, null, "16T00:00"],
])("says of the last reset of a limit that no reading shows: %s", (...row) => {
  const [, durationSeconds, last, due] = row;
  const [store, nowMs, resetsAtMs] = [openStore(), at("10T14:00"), at(due)];
  store.recordSnapshots([reading({ capturedAtMs: at("10T10:00"), durationSeconds, resetsAtMs })]);
  expect(store.queryHistory({ nowMs, days: 7 }).series).toMatchObject([
    {
      mostRecentResetAtMs: last && at(last),
      mostRecentResetObserved: false,
      nextResetAtMs: resetsAtMs > nowMs ? resetsAtMs : null,
    },
  ]);
});

it("reads a database that its owner set to answer with BigInts", () => {
  const db = new DatabaseSync(":memory:", { readBigInts: true });
  onTestFinished(() => db.close());
  const store = new QuotaHistoryStore({ db });
  store.recordSnapshots([reading({ capturedAtMs: at("15T10:00"), usedPct: 80 })]);
  store.recordSnapshots([reading({ capturedAtMs: at("15T11:00"), usedPct: 0 })]);
  const { series } = store.queryHistory({ nowMs: at("15T12:00"), days: 1 });
  expect(balancesOf(series[0])).toEqual([20, 100]);
  expect(reasonsOf(series[0])).toEqual(["rebound"]);
});

it("reads a history as of one moment, whatever another connection writes meanwhile", async () => {
  const path = join(await tempFolder(), "quota-history.sqlite");
  const other = openStore(path);
  other.recordSnapshots([reading({ capturedAtMs: at("15T10:00") })]);
  const db = new DatabaseSync(path);
  onTestFinished(() => db.close());
  const store = new QuotaHistoryStore({ db });
  const prepare = db.prepare.bind(db);
  let usedPct = 0;
  vi.spyOn(db, "prepare").mockImplementation((sql) => {
    other.recordSnapshots([reading({ capturedAtMs: at("15T11:00") + ++usedPct, usedPct })]);
    return prepare(sql);
  });
  const { series } = store.queryHistory({ nowMs: at("15T12:00"), days: 1 });
  expect(usedPct).toBeGreaterThan(1);
  expect(balancesOf(series[0]).at(-1)).toBe(series[0]!.currentRemainingPct);
});

it("closes a database it cannot set up", () => {
  const close = vi.fn();
  class Broken {
    close = close;
    exec() {
      throw new Error("no schema");
    }
  }
  const loadSqlite = () => Broken as unknown as typeof DatabaseSync;
  expect(() => new QuotaHistoryStore({ path: ":memory:", loadSqlite })).toThrow("no schema");
  expect(close).toHaveBeenCalledOnce();
});
