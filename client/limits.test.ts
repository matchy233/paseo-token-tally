// Ported from T3 Code (MIT, Copyright (c) 2026 T3 Tools Inc.): packages/shared/src/usageLimits.test.ts
import { describe, expect, it } from "vitest";
import {
  collectLimitPools,
  displayLimitWindows,
  elapsedShare,
  paceOf,
  paceRemainingPercent,
  remainingPercent,
  resetCountdown,
  type LimitAccount,
  type LimitWindow,
} from "./limits.js";

const now = Date.parse("2026-09-03T12:00:00.000Z");

const window = {
  id: "five_hour",
  kind: "session",
  label: "Session",
  usedPercent: 40,
  windowDurationMins: 300,
  resetsAt: "2026-09-03T14:00:00.000Z",
} as const;

const weekly = {
  ...window,
  id: "seven_day",
  kind: "weekly",
  label: "Weekly",
  windowDurationMins: 7 * 24 * 60,
} as const;

const account = (
  key: string,
  windows: readonly LimitWindow[],
  driver = "claude",
): LimitAccount => ({
  key,
  driver,
  providerLabel: "Claude",
  displayName: key,
  email: undefined,
  plan: undefined,
  planLabel: undefined,
  source: undefined,
  checkedAt: "2026-09-03T11:00:00.000Z",
  windows,
});

const keys = (pool: ReturnType<typeof collectLimitPools>[number]) =>
  pool.windows.map((row) =>
    row.columns.map((member) => (member.window ? member.account.key : null)),
  );

describe("pace", () => {
  it("places the clock three fifths through a five-hour window with two hours left", () => {
    expect(elapsedShare(window, now)).toBeCloseTo(0.6);
    expect(paceRemainingPercent(window, now)).toBe(40);
    expect(paceOf(window, now)).toBe("under");
    expect(paceOf({ ...window, usedPercent: 62 }, now)).toBe("on");
    expect(paceOf({ ...window, usedPercent: 80 }, now)).toBe("ahead");
  });

  it("counts a five point gap as on pace", () => {
    expect(paceOf({ ...window, usedPercent: 65 }, now)).toBe("on");
    expect(paceOf({ ...window, usedPercent: 55 }, now)).toBe("on");
    expect(paceOf({ ...window, usedPercent: 65.1 }, now)).toBe("ahead");
    expect(paceOf({ ...window, usedPercent: 54.9 }, now)).toBe("under");
  });

  it("needs a reset clock and a window length", () => {
    expect(paceOf({ ...window, resetsAt: undefined }, now)).toBeNull();
    expect(paceOf({ ...window, windowDurationMins: undefined }, now)).toBeNull();
    expect(paceOf({ ...window, windowDurationMins: 0 }, now)).toBeNull();
    expect(paceRemainingPercent({ ...window, resetsAt: "nonsense" }, now)).toBeNull();
  });

  it("clamps the clock inside the window", () => {
    expect(elapsedShare({ ...window, resetsAt: "2026-09-03T20:00:00.000Z" }, now)).toBe(0);
    expect(elapsedShare({ ...window, resetsAt: "2026-09-03T11:00:00.000Z" }, now)).toBe(1);
  });

  it("projects runsOutInMs when burning faster than even pace and returns null otherwise", () => {
    // 5h window, 2h left => 3h elapsed. At 75% used, remaining 25% lasts 1h (< 2h until reset).
    const fast = account("fast", [{ ...window, usedPercent: 75 }]);
    const [fastRow] = collectLimitPools([fast], now)[0]!.windows;
    expect(fastRow?.pace).toBe("ahead");
    expect(fastRow?.runsOutInMs).toBe(60 * 60_000);

    // At 40% used after 3h elapsed, projected at reset is 66.7% <= 100 => does not run out.
    const slow = account("slow", [{ ...window, usedPercent: 40 }]);
    const [slowRow] = collectLimitPools([slow], now)[0]!.windows;
    expect(slowRow?.pace).toBe("under");
    expect(slowRow?.runsOutInMs).toBeNull();
  });
});

describe("remainingPercent", () => {
  it("rounds and clamps the unused share", () => {
    expect(remainingPercent({ usedPercent: 33.6 })).toBe(66);
    expect(remainingPercent({ usedPercent: -5 })).toBe(100);
    expect(remainingPercent({ usedPercent: 120 })).toBe(0);
  });
});

describe("resetCountdown", () => {
  it("reads now, momentarily or a duration", () => {
    expect(resetCountdown({ resetsAt: "2026-09-03T12:00:00.000Z" }, now)).toEqual({ kind: "now" });
    expect(resetCountdown({ resetsAt: "2026-09-03T12:00:59.000Z" }, now)).toEqual({
      kind: "momentarily",
    });
    expect(resetCountdown({ resetsAt: "2026-09-03T12:01:00.000Z" }, now)).toEqual({
      kind: "in",
      ms: 60_000,
    });
    expect(resetCountdown({}, now)).toBeNull();
  });
});

describe("pooled account columns", () => {
  // regression: #20349 sessions stay visible while the weekly quota is exhausted
  it.each([
    ["claude", "13:00", 40, "14:00", 100],
    ["codex", "14:00", 100, "14:00", 100],
    ["claude", "15:00", 100, "15:00", 100],
    ["codex", "15:00", 40, "14:00", 60],
  ] as const)(
    "%s session resetting at %s with %i percent spent becomes usable at %s with %i percent restored",
    (driver, sessionReset, usedPercent, usableAt, restoresPercent) => {
      const at = (time: string) => `2026-09-03T${time}:00.000Z`;
      const a = account(
        "a",
        [
          {
            ...window,
            id: driver === "codex" ? "primary" : window.id,
            usedPercent,
            resetsAt: at(sessionReset),
          },
          {
            ...weekly,
            id: driver === "codex" ? "secondary" : weekly.id,
            usedPercent: 100,
            resetsAt: at("14:00"),
          },
        ],
        driver,
      );
      const [session] = collectLimitPools([a], now)[0]!.windows;
      expect.soft(session?.remainingPercent).toBe(0);
      expect(session?.resets[0]).toMatchObject({ at: Date.parse(at(usableAt)), restoresPercent });
    },
  );

  it("excludes weekly-blocked sessions from the pool without changing model allowances", () => {
    const blocked = account("blocked", [
      window,
      { ...weekly, usedPercent: 100 },
      { ...weekly, id: "seven_day_fable", label: "Weekly · Fable", usedPercent: 20 },
    ]);
    const accounts = [
      blocked,
      account("available", [
        { ...window, usedPercent: 20 },
        { ...weekly, usedPercent: 99 },
        { ...weekly, id: "seven_day_fable", label: "Weekly · Fable", usedPercent: 40 },
      ]),
      { ...blocked, key: "cursor", driver: "cursor" },
    ];
    const snapshot = structuredClone(accounts);
    const [claude, cursor] = collectLimitPools(accounts, now);
    expect.soft(claude?.windows.map((row) => row.remainingPercent)).toEqual([40, 1, 70]);
    expect
      .soft(claude?.windows.map((row) => row.label))
      .toEqual(["Session", "Weekly", "Weekly · Fable"]);
    expect.soft(cursor?.windows.map((row) => row.remainingPercent)).toEqual([60, 0, 80]);
    expect(accounts).toEqual(snapshot);
  });

  it("keeps session columns across rows with opposite reset and usage orders", () => {
    const accounts = [
      account("a", [
        { ...weekly, usedPercent: 80, resetsAt: "2026-09-05T12:00:00.000Z" },
        { ...window, usedPercent: 10, resetsAt: "2026-09-03T15:00:00.000Z" },
      ]),
      account("b", [
        { ...weekly, usedPercent: 20, resetsAt: "2026-09-06T12:00:00.000Z" },
        { ...window, usedPercent: 90, resetsAt: "2026-09-03T13:00:00.000Z" },
      ]),
    ];
    const [pool] = collectLimitPools(accounts, now);
    expect(pool!.accounts.map((entry) => entry.key)).toEqual(["b", "a"]);
    expect(keys(pool!)).toEqual([
      ["b", "a"],
      ["b", "a"],
    ]);
    expect(pool!.windows[1]!.resets.map((reset) => reset.member.account.key)).toEqual(["a", "b"]);
    expect(pool!.windows[1]!.remainingPercent).toBe(50);
    expect(keys(collectLimitPools(accounts.toReversed(), now)[0]!)).toEqual(keys(pool!));
  });

  it.each([undefined, "invalid", "2026-09-03T11:30:00.000Z"])(
    "keeps blocked sessions empty without predicting a refill from a missing or stale clock (%s)",
    (resetsAt) => {
      const [pool] = collectLimitPools(
        [
          account("session-clock", [
            { ...window, resetsAt },
            { ...weekly, usedPercent: 100 },
          ]),
          account("weekly-clock", [window, { ...weekly, usedPercent: 100, resetsAt }]),
        ],
        now,
      );
      expect(pool!.windows[0]).toMatchObject({ remainingPercent: 0, pace: null, resets: [] });
      expect(pool!.windows[0]!.members.map((member) => member.refillPercent)).toEqual([0, 0]);
      expect(pool!.windows[0]!.columns.map((column) => column.window?.resetsAt)).toEqual([
        undefined,
        undefined,
      ]);
    },
  );

  it("refills a blocked session in full when both clocks land together", () => {
    const at = "2026-09-03T14:00:00.000Z";
    const [pool] = collectLimitPools(
      [
        account("a", [
          { ...window, resetsAt: at },
          { ...weekly, usedPercent: 100, resetsAt: at },
        ]),
      ],
      now,
    );
    expect(pool!.windows[0]!.resets[0]).toMatchObject({ at: Date.parse(at), restoresPercent: 100 });
  });

  it("refills an unspent session in full once the weekly quota returns", () => {
    const [pool] = collectLimitPools(
      [
        account(
          "a",
          [
            { ...window, id: "primary", usedPercent: 0, resetsAt: "2026-09-03T15:00:00.000Z" },
            { ...weekly, id: "secondary", usedPercent: 100, resetsAt: "2026-09-03T14:00:00.000Z" },
          ],
          "codex",
        ),
      ],
      now,
    );
    expect(pool!.windows[0]!.resets[0]?.restoresPercent).toBe(100);
  });

  it.each([
    ["weekly", window.resetsAt, "2026-09-03T12:00:00.000Z"],
    ["session", "2026-09-03T12:00:00.000Z", "2026-09-03T15:00:00.000Z"],
  ])("predicts no refill when the %s clock lands exactly now", (_clock, sessionAt, weeklyAt) => {
    const [pool] = collectLimitPools(
      [
        account("a", [
          { ...window, resetsAt: sessionAt },
          { ...weekly, usedPercent: 100, resetsAt: weeklyAt },
        ]),
      ],
      now,
    );
    expect(pool!.windows[0]!.members[0]!.refillPercent).toBe(0);
  });

  it("orders by usable session refill and clears suppression after a fresh weekly reading", () => {
    const blocked = account("blocked", [
      { ...window, resetsAt: "2026-09-03T13:00:00.000Z" },
      { ...weekly, usedPercent: 100, resetsAt: "2026-09-03T15:00:00.000Z" },
    ]);
    const available = account("available", [window]);
    const [before] = collectLimitPools([blocked, available], now);
    expect(before!.accounts.map((entry) => entry.key)).toEqual(["available", "blocked"]);
    expect(before!.windows[0]!.remainingPercent).toBe(30);
    const refreshed = {
      ...blocked,
      checkedAt: "2026-09-03T12:00:00.000Z",
      windows: [blocked.windows[0]!, { ...weekly, usedPercent: 10 }],
    };
    const [after] = collectLimitPools([refreshed, available], now);
    expect(after!.accounts.map((entry) => entry.key)).toEqual(["blocked", "available"]);
    expect(after!.windows[0]!.remainingPercent).toBe(60);
    expect(after!.windows[0]!.resets[0]).toMatchObject({
      at: Date.parse("2026-09-03T13:00:00.000Z"),
      restoresPercent: 20,
    });
  });

  it("preserves gaps without counting missing windows toward pooled quota", () => {
    const [pool] = collectLimitPools(
      [
        account("a", [window]),
        account("b", [
          { ...window, resetsAt: "2026-09-03T15:00:00.000Z" },
          { ...weekly, usedPercent: 80 },
        ]),
        account("c", [weekly]),
      ],
      now,
    );
    expect(keys(pool!)).toEqual([
      ["a", "b", null],
      [null, "b", "c"],
    ]);
    expect(pool!.windows[1]!.members.map((member) => member.account.key)).toEqual(["b", "c"]);
    expect(pool!.windows[1]!.remainingPercent).toBe(40);
    expect(pool!.windows[1]!.resets.map((reset) => reset.restoresPercent)).toEqual([40, 20]);
  });

  it("falls back to weekly resets when no account reports a session", () => {
    const [pool] = collectLimitPools(
      [
        account("a", [{ ...weekly, resetsAt: "2026-09-06T12:00:00.000Z" }]),
        account("b", [{ ...weekly, resetsAt: "2026-09-05T12:00:00.000Z" }]),
      ],
      now,
    );
    expect(keys(pool!)).toEqual([["b", "a"]]);
  });

  it("orders accounts with the same reset by name, then key", () => {
    const [pool] = collectLimitPools([account("b", [weekly]), account("a", [weekly])], now);
    expect(pool!.accounts.map((entry) => entry.key)).toEqual(["a", "b"]);
    const twins = [
      { ...account("y", [weekly]), displayName: "Same" },
      { ...account("x", [weekly]), displayName: "same" },
    ];
    expect(collectLimitPools(twins, now)[0]!.accounts.map((entry) => entry.key)).toEqual([
      "x",
      "y",
    ]);
  });

  it("pools Codex windows by kind, whichever slot reported them", () => {
    const codex = (key: string, slots: readonly string[]) =>
      account(
        key,
        slots.map((slot) => ({ ...weekly, id: slot, usedPercent: 50 })),
        "codex",
      );
    for (const order of [
      [codex("business", ["primary"]), codex("plus", ["secondary"])],
      [codex("plus", ["secondary"]), codex("business", ["primary"])],
    ]) {
      const windows = collectLimitPools(order, now)[0]!.windows;
      expect(windows.map((row) => row.id)).toEqual(["weekly"]);
      expect(windows[0]?.members).toHaveLength(2);
    }
    expect(
      collectLimitPools(
        [codex("a", ["secondary"]), codex("b", ["primary", "secondary"])],
        now,
      )[0]!.windows.map((row) => row.id),
    ).toEqual(["weekly", "weekly:secondary"]);
  });

  it("weights pooled quota and resets by each account's plan capacity", () => {
    const [pool] = collectLimitPools(
      [
        { ...account("max", [{ ...window, usedPercent: 100 }]), plan: "Max" },
        { ...account("pro", [{ ...window, usedPercent: 0 }]), plan: "Pro" },
      ],
      now,
    );
    // Max 5x holds 5 of the pool's 6 capacity parts.
    expect(pool!.windows[0]!.remainingPercent).toBe(17);
    expect(
      pool!.windows[0]!.resets.map((reset) => [reset.member.account.key, reset.restoresPercent]),
    ).toContainEqual(["max", 83]);
    const [unknown] = collectLimitPools(
      [
        { ...account("max", [{ ...window, usedPercent: 100 }]), plan: "Max" },
        account("other", [{ ...window, usedPercent: 0 }]),
      ],
      now,
    );
    expect(unknown!.windows[0]!.remainingPercent).toBe(50);
  });

  it("weights pooled pace by plan capacity", () => {
    const [pool] = collectLimitPools(
      [
        { ...account("max", [{ ...window, usedPercent: 90 }]), plan: "Max" },
        {
          ...account("pro", [{ ...window, usedPercent: 0, resetsAt: "2026-09-03T16:00:00.000Z" }]),
          plan: "Pro",
        },
      ],
      now,
    );
    // Unweighted, 45% used against 40% elapsed would read on pace.
    expect(pool!.windows[0]!.pace).toBe("ahead");
    const [light] = collectLimitPools(
      [
        { ...account("max", [{ ...window, usedPercent: 10 }]), plan: "Max" },
        {
          ...account("pro", [{ ...window, usedPercent: 0, resetsAt: "2026-09-03T16:00:00.000Z" }]),
          plan: "Pro",
        },
      ],
      now,
    );
    // 8% used against 53% elapsed.
    expect(light!.windows[0]!.pace).toBe("under");
  });

  it("weights pooled Codex session and weekly quota by plan capacity", () => {
    const pooled = (kind: LimitWindow["kind"], plan: string, other: string) =>
      collectLimitPools(
        [
          {
            ...account("big", [{ ...window, kind, usedPercent: 100 }], "codex"),
            plan,
          },
          {
            ...account("small", [{ ...window, kind, usedPercent: 0 }], "codex"),
            plan: other,
          },
        ],
        now,
      )[0]!.windows[0]!;
    // Pro 200 holds 20 of the pool's 21 capacity parts.
    expect(pooled("weekly", "Pro 200", "Plus").remainingPercent).toBe(5);
    expect(pooled("session", "Pro 200", "Plus").remainingPercent).toBe(5);
    expect(pooled("weekly", "Pro 100", "Plus").remainingPercent).toBe(17);
    expect(pooled("weekly", "Pro 200", "Plus").resets.map((r) => r.restoresPercent)).toContain(95);
    expect(pooled("monthly", "Pro 200", "Plus").remainingPercent).toBe(50);
  });

  it("weighs plans only for Claude sessions", () => {
    const plans = (driver: string, kind: LimitWindow["kind"]) =>
      collectLimitPools(
        [
          { ...account("max", [{ ...window, kind, usedPercent: 100 }], driver), plan: "Max" },
          { ...account("pro", [{ ...window, kind, usedPercent: 0 }], driver), plan: "Pro" },
        ],
        now,
      )[0]!.windows[0]!.remainingPercent;
    expect(plans("claude", "session")).toBe(17);
    expect(plans("claude", "weekly")).toBe(50);
    expect(plans("cursor", "session")).toBe(50);
  });

  it("judges pooled pace only from windows with a clock", () => {
    const [pool] = collectLimitPools(
      [
        account("a", [{ ...window, usedPercent: 80 }]),
        account("b", [{ ...window, usedPercent: 0, resetsAt: undefined }]),
      ],
      now,
    );
    expect(pool!.windows[0]!.pace).toBe("ahead");
    expect(pool!.windows[0]!.remainingPercent).toBe(60);
  });

  it("orders pooled windows session, weekly, monthly, other", () => {
    const [pool] = collectLimitPools(
      [
        account("a", [
          { ...window, id: "o", kind: "other" },
          { ...window, id: "m", kind: "monthly" },
          weekly,
          window,
        ]),
      ],
      now,
    );
    expect(pool!.windows.map((row) => row.kind)).toEqual(["session", "weekly", "monthly", "other"]);
  });
});

describe("displayLimitWindows", () => {
  it("groups Antigravity windows by family, Gemini first, session before weekly", () => {
    const ids = ["gemini-argon-weekly", "3p-weekly", "gemini-weekly", "3p-5h", "gemini-5h"];
    const windows = ids.map((id) => ({
      ...(id.endsWith("5h") ? window : weekly),
      id,
    }));
    const [pool] = collectLimitPools([account("a", windows, "antigravity")], now);
    expect(displayLimitWindows(pool!).map((row) => row.id)).toEqual([
      "gemini-5h",
      "gemini-weekly",
      "gemini-argon-weekly",
      "3p-5h",
      "3p-weekly",
    ]);
  });

  it("leaves other providers in pool order", () => {
    const [pool] = collectLimitPools([account("a", [weekly, window])], now);
    expect(displayLimitWindows(pool!)).toBe(pool!.windows);
  });
});
