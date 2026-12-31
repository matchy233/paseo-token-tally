import { findSvgIconProblem } from "@getpaseo/plugin";
import { describe, expect, it } from "vitest";
import type { AntigravityLoginLimits } from "../shared/contracts/antigravityLimits.js";
import type { QuotaResetReason, QuotaWindowSeries } from "../shared/contracts/quota.js";
import { knownProvider } from "../shared/contracts/quotaSnapshots.js";
import { vibeListedUsage } from "../shared/mistralVibe.fixtures.js";
import { ALL_PROVIDERS } from "./aggregate.js";
import {
  antigravityTarget,
  updateAntigravityLogins,
  withAntigravityLogins,
} from "./antigravityLogins.js";
import { sessionsKnown } from "./breakdown.js";
import {
  cycleChartGeometry,
  cycleChartSvg,
  cycleSlotIndexAt,
  multiCycleResetSummaries,
} from "./cycleChart.js";
import { limitAccounts } from "./limitAccounts.js";
import { hatchTemplateSvg, hatchWidthPercent, paceMark } from "./limitBar.js";
import { limitsModel, poolBarLayout } from "./limitCards.js";
import { collectLimitPools, elapsedShare, type LimitWindow, remainingPercent } from "./limits.js";
import { formatResetsIn } from "./limitsCopy.js";
import { providerColors } from "./providers.js";
import {
  contrastRatio,
  ensureChartContrast,
  presentResetReasons,
  quotaChartGeometry,
  quotaChartSvg,
  resetLabelPlacements,
  resetMarkerIndices,
  resetReasonByBucket,
} from "./quotaChart.js";
import { bucket, limitAccount, quotaReset, quotaSeries } from "./quotaHistory.fixtures.js";
import { redactedPlaceholder, sensitiveParts } from "./redaction.js";
import { accountEmail, withResetCredits } from "./resetCredits.js";
import { NO_FILTER } from "./screenFilter.js";
import { darkTheme, theme } from "./theme.fixtures.js";
import { UsagePreferencesSchema } from "./usagePreferences.js";
import type { ProviderUsage } from "./usageReports.js";
import {
  accountChipLabel,
  matchWindowHistory,
  mergePassiveCodexBackfill,
} from "./windowHistory.js";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const HALF_DAY = 12 * HOUR;
const NOW = Date.parse("2026-12-20T15:30:00Z");
const BASE = Date.parse("2026-12-10T00:00:00Z");
const iso = (ms: number) => new Date(ms).toISOString();

const WEEKLY = {
  id: "weekly",
  label: "Weekly",
  usedPct: 25,
  resetsAt: "2026-12-26T00:00:00Z",
  durationSeconds: 7 * 24 * 3600,
};

const usage = (overrides: Partial<ProviderUsage> = {}): ProviderUsage => ({
  providerId: "claude",
  displayName: "Claude (me@example.com)",
  sourceLabel: "Claude",
  status: "available",
  planLabel: "Max",
  fetchedAt: "2026-12-20T06:00:00Z",
  windows: [],
  error: null,
  ...overrides,
});

const bar = (index: number, remainingPct: number | null, reset?: QuotaResetReason) =>
  bucket(BASE + index * HALF_DAY, remainingPct, HALF_DAY, reset);

const SESSION: LimitWindow = {
  id: "five_hour",
  kind: "session",
  label: "Session",
  usedPercent: 75,
  windowDurationMins: 300,
  resetsAt: iso(NOW + 2 * HOUR),
};

describe("accounts read from usage reports", () => {
  it("orders them, parts off balance-only reports and problems, and drops figures that are no numbers", () => {
    const balance = {
      id: "extra_usage",
      label: "Extra usage",
      used: 8,
      remaining: 12,
      limit: 20,
      unit: "usd" as const,
      resetsAt: "1970-01-01T00:00:00Z",
      tone: "warning" as const,
    };
    const unread = { ...balance, used: Number.NaN, remaining: Number.POSITIVE_INFINITY };
    const { accounts, balances, problems } = limitAccounts([
      usage({ providerId: "pi", balances: [unread] }),
      usage({ windows: [WEEKLY], balances: [balance] }),
      ...["codex", "kimi", "kilo", "omp"].map((providerId) =>
        usage({ providerId, windows: [WEEKLY] }),
      ),
      usage({ status: "error", error: "Login rejected" }),
    ]);
    expect(accounts.map(({ driver }) => driver)).toEqual([
      "codex",
      "claude",
      "omp",
      "kilo",
      "kimi",
    ]);
    expect(accounts[1]?.balances).toEqual([{ ...balance, resetsAt: null }]);
    expect(balances).toMatchObject([{ balances: [{ used: null, remaining: null, limit: 20 }] }]);
    expect(problems).toMatchObject([{ status: "error", message: "Login rejected" }]);
  });

  it.each([
    ["omp", "omp"],
    ["token-tally-omp", "omp"],
    ["oh-my-pi", "omp"],
    ["compatible", null],
    ["composer", null],
  ])("knows the source %s as %s", (source, provider) => {
    expect(knownProvider(source)).toBe(provider);
  });

  it("reads Mistral Vibe's allowances as monthly windows of unknown length", () => {
    const { accounts } = limitAccounts([
      { ...vibeListedUsage, sourceLabel: null, fetchedAt: null, error: null },
    ]);
    expect(accounts[0]?.windows).toMatchObject([
      { id: "monthly", kind: "monthly", windowDurationMins: undefined },
      { id: "api_monthly", kind: "monthly", windowDurationMins: undefined },
    ]);
    expect(ALL_PROVIDERS.has("mistral-vibe" as never)).toBe(false);
  });

  it("keeps a saved filter that hides Mistral Vibe, which leaves project session counts known", () => {
    const filter = { ...NO_FILTER, providers: ["mistral-vibe", "grok"] };
    expect(UsagePreferencesSchema.parse({ filter }).filter.providers).toEqual(filter.providers);
    expect(sessionsKnown({ ...NO_FILTER, providers: ["mistral-vibe"] })).toBe(true);
    expect(sessionsKnown(filter)).toBe(false);
  });

  it("gives reset credits to the login they belong to", () => {
    const [first, second] = ["a@x.com", "b@x.com"].map((email) =>
      limitAccount({ key: email, driver: "claude", displayName: `Claude (${email})`, email }),
    );
    const credits = {
      provider: "claude" as const,
      email: "B@x.com",
      availableCount: 2,
      options: [],
    };
    const owners = withResetCredits([first!, second!], [credits]);
    expect(owners.map(({ resetCredits }) => resetCredits)).toEqual([undefined, credits]);
  });

  it("finds and masks the email in an account's name", () => {
    expect(accountEmail("Claude (Me@Example.com)")).toBe("me@example.com");
    expect(redactedPlaceholder("me@example.com")).not.toContain("me@example.com");
    expect(sensitiveParts("Claude (Me@X.com)")).toEqual([
      { text: "Claude (", sensitive: false },
      { text: "Me@X.com", sensitive: true },
      { text: ")", sensitive: false },
    ]);
  });

  it("names an account by what tells it from the others, or by its number when masked", () => {
    const everyone = ["dev@work.io", "dev@home.io", "solo@other.io"].map((email) =>
      limitAccount({ key: email, email }),
    );
    const label = (index: number, masked: boolean) =>
      accountChipLabel({ profileNumber: index + 1, account: everyone[index]! }, everyone, masked);
    expect([label(0, false), label(2, false), label(0, true)]).toEqual([
      "dev@work.io",
      "solo",
      "Profile 1",
    ]);
  });
});

describe("Antigravity logins", () => {
  const windowUsed = (usedPct: number | null) =>
    usedPct === null ? [] : [{ ...WEEKLY, id: "gemini-weekly", usedPct }];
  /** A report of Paseo's, read at `hour`; a bare one names no account. */
  const report = (name: string | null, usedPct: number | null, hour = 6, more = {}) =>
    usage({
      providerId: "antigravity",
      displayName: name ? `Antigravity (${name}@example.com)` : "Antigravity",
      sourceLabel: "Antigravity",
      fetchedAt: `2026-12-20T0${hour}:00:00Z`,
      windows: windowUsed(usedPct),
      ...more,
    });
  /** What the plugin read of a login at 6:00, or that it failed. */
  const login = (
    name: string,
    usedPct: number | null,
    isDefault?: boolean,
  ): AntigravityLoginLimits => ({
    email: `${name}@example.com`,
    planLabel: null,
    windows: windowUsed(usedPct),
    fetchedAt: usedPct === null ? null : "2026-12-20T06:00:00Z",
    error: usedPct === null ? "timeout" : null,
    ...(isDefault === undefined ? {} : { isDefault }),
  });
  const read = (reports: readonly ProviderUsage[]) =>
    reports.map(
      ({ displayName, windows }) =>
        `${displayName.replace("@example.com", "")} ${windows[0]?.usedPct}`,
    );

  it.each<[string, ProviderUsage[], AntigravityLoginLimits[], string[]]>([
    [
      "names a bare report after the default login and takes the newer figures",
      [report(null, 10, 5)],
      [login("main", 25, true), login("alt", 25, false)],
      ["Antigravity (main) 25", "Antigravity (alt) 25"],
    ],
    [
      "names a bare report also when its login could not be read",
      [report(null, 33)],
      [login("main", null, true)],
      ["Antigravity (main) 33"],
    ],
    [
      "drops an older bare report of a login that has its own",
      [report(null, 0, 5), report("main", 31), report("alt", 0)],
      [login("main", 31, true), login("alt", 0, false)],
      ["Antigravity (main) 31", "Antigravity (alt) 0"],
    ],
    [
      "takes the figures of a newer bare report",
      [report(null, 40, 7), report("main", 10, 5)],
      [login("main", 25, true), login("alt", 0, false)],
      ["Antigravity (main) 40", "Antigravity (alt) 0"],
    ],
    [
      "leaves other providers and unknown accounts alone",
      [usage({ displayName: "Claude" }), report("other", 5)],
      [login("only", 50)],
      ["Claude undefined", "Antigravity (other) 5", "Antigravity (only) 50"],
    ],
    [
      "does not guess whose a bare report is without a default login",
      [report(null, 5), report("main", 5)],
      [login("main", 25), login("alt", 25)],
      ["Antigravity 5", "Antigravity (main) 5", "Antigravity (alt) 25"],
    ],
    [
      "keeps a bare report apart from a sole login that is not the default",
      [report(null, 10, 5)],
      [login("alt", 50, false)],
      ["Antigravity 10", "Antigravity (alt) 50"],
    ],
    [
      "keeps several bare reports, which may be different accounts",
      [report(null, 10, 5), report(null, 45, 7)],
      [login("main", 25, true)],
      ["Antigravity 10", "Antigravity 45", "Antigravity (main) 25"],
    ],
  ])("%s", (_, reports, logins, expected) => {
    expect(read(withAntigravityLogins(reports, logins))).toEqual(expected);
  });

  it("keeps the balances of a bare report", () => {
    const balances = [{ id: "credits", label: "Credits", remaining: 12, unit: "credits" }];
    const merged = withAntigravityLogins(
      [report(null, null, 4, { balances }), report("main", 31)],
      [login("main", 31, true)],
    );
    expect(read(merged)).toEqual(["Antigravity (main) 31"]);
    expect(merged[0]?.balances).toEqual(balances);
  });

  it("refreshes one login and cannot tell two unnamed accounts apart", () => {
    const main = login("main", 25, true);
    const fresh = login("alt", 25, false);
    expect(
      updateAntigravityLogins([main, login("alt", null, false)], [fresh], fresh.email),
    ).toEqual([main, fresh]);
    const unnamed = ["left", "right"].map((reportId) => report(null, null, 6, { reportId }));
    expect(antigravityTarget(unnamed, "left")).toBeUndefined();
  });
});

describe("a Claude login whose saved token expired", () => {
  it.each([
    ["laptop", null, {}, "laptop expired 1d ago", "`claude` there once"],
    [
      "laptop",
      "~/.claude.work",
      {},
      "laptop for ~/.claude.work expired 1d ago",
      "`CLAUDE_CONFIG_DIR=~/.claude.work claude` there once",
    ],
    [
      "desktop",
      "~\\.claude.work",
      { windows: true },
      "desktop for ~\\.claude.work expired 1d ago",
      "`claude` there once with CLAUDE_CONFIG_DIR set to that directory",
    ],
    [" ", null, { expiresAt: "" }, "this machine expired", "`claude` there once"],
    [
      "laptop",
      "~/Claude's homes/work",
      {},
      "laptop for ~/Claude's homes/work expired 1d ago",
      "`CLAUDE_CONFIG_DIR=~/'Claude'\\''s homes/work' claude` there once",
    ],
    [
      "laptop",
      "/srv/claude homes",
      {},
      "laptop for /srv/claude homes expired 1d ago",
      "`CLAUDE_CONFIG_DIR='/srv/claude homes' claude` there once",
    ],
  ])(
    "on %j in %j says where the token is and how to refresh it",
    (machine, home, more, at, run) => {
      const login = {
        email: "me@example.com",
        planLabel: null,
        windows: [],
        fetchedAt: null,
        error: { expiresAt: iso(NOW - 24 * HOUR), configDir: home, windows: false, ...more },
      };
      const { problems } = limitsModel(
        [],
        new Set(["claude"]),
        NOW,
        undefined,
        [login],
        [],
        machine,
      );
      expect(problems.map(({ message }) => message)).toEqual([
        `The token saved on ${at}; the account is not signed out. Run ${run} to refresh it.`,
      ]);
    },
  );
});

describe("a pool of accounts", () => {
  const pooled = (count: number, usedPercent = SESSION.usedPercent) => {
    const accounts = Array.from({ length: count }, (_, index) =>
      limitAccount({ key: `${index}`, windows: [{ ...SESSION, usedPercent }] }),
    );
    return collectLimitPools(accounts, NOW)[0]!.windows[0]!;
  };

  it("tells the pace and when it runs out from the share of the window gone by", () => {
    expect(elapsedShare(SESSION, NOW)).toBeCloseTo(0.6);
    expect(pooled(1)).toMatchObject({ runsOutInMs: HOUR, pace: "ahead" });
    expect(pooled(1, 62).pace).toBe("on");
    expect(remainingPercent({ usedPercent: 33.6 })).toBe(66);
    expect(formatResetsIn(iso(NOW + MINUTE), NOW)).toBe("resets in 1m");
  });

  it("marks the pace on its bar and hatches the rest in an SVG Paseo accepts", () => {
    expect(paceMark(40, 200)).toEqual({ at: 80, gapStart: 77, gapEnd: 83 });
    expect(paceMark(50, 5)).toBeNull();
    expect(hatchWidthPercent(31, 69, true)).toBe(69);
    expect(findSvgIconProblem(hatchTemplateSvg(1024, 32))).toBeNull();
  });

  it.each([
    { accounts: 3, width: 700, rows: [3], legend: 0 },
    { accounts: 3, width: 500, rows: [3], legend: 3 },
    // Not measured yet.
    { accounts: 3, width: 0, rows: [3], legend: 0 },
    // Two would fit, which would leave the third alone on a row.
    { accounts: 3, width: 340, rows: [1, 1, 1], legend: 3 },
    { accounts: 2, width: 340, rows: [2], legend: 2 },
    { accounts: 2, width: 240, rows: [1, 1], legend: 2 },
  ])("puts $accounts accounts in rows of $rows at $width px", ({ accounts, width, ...layout }) => {
    const { rows, legend, columnsPerRow } = poolBarLayout(pooled(accounts), width);
    expect({ rows: rows.map((row) => row.length), legend: legend.length }).toEqual(layout);
    expect(columnsPerRow).toBe(layout.rows[0]);
  });
});

describe("the history of a limit window", () => {
  const pool = collectLimitPools([limitAccount({ windows: [SESSION] })], NOW)[0]!;
  const historyIn = (series: QuotaWindowSeries[], codexAccounts?: number | null) =>
    matchWindowHistory(pool, pool.windows[0]!, series, codexAccounts)[0]?.series;

  it("is found by the length of the window, not by its name", () => {
    const primary = quotaSeries({ windowId: "primary", durationSeconds: 5 * 3600 });
    const spark = quotaSeries({ windowId: "codex:spark", windowLabel: "Spark · 5h" });
    expect(historyIn([spark, primary])).toBe(primary);
  });

  it("comes from local Codex sessions only where a single account can have written them", () => {
    const local = quotaSeries({
      accountKey: "codex-passive",
      windowId: "primary",
      durationSeconds: 5 * 3600,
    });
    expect(historyIn([local])).toBe(local);
    expect(historyIn([local], 2)).toBeNull();
    expect(historyIn([local], null)).toBeNull();
    for (const accountKey of ["codex-passive:work", "work@example.com"]) {
      expect(historyIn([local, quotaSeries({ accountKey })]), accountKey).toBeNull();
    }
  });

  it("takes plan, resets and reset reasons it lacks from local sessions, each reset once", () => {
    const at = BASE + HOUR;
    const merged = mergePassiveCodexBackfill(
      quotaSeries({
        planLabel: null,
        bars: [bar(0, 100)],
        resets: [quotaReset(at, "scheduled", 20)],
      }),
      quotaSeries({
        planLabel: "Pro 100",
        bars: [bar(0, 100, "rebound")],
        resets: [quotaReset(at + 15_000, "scheduled", 20)],
      }),
    );
    expect(merged.planLabel).toBe("Pro 100");
    expect(merged.resets).toHaveLength(1);
    expect(merged.bars).toMatchObject([{ hasReset: true, resetReasons: ["rebound"] }]);
  });
});

describe("the quota chart", () => {
  const drawn = (runs: ReturnType<typeof quotaChartGeometry>["runs"]) =>
    runs.map(({ points }) => points.map(({ index, remainingPct }) => [index, remainingPct]));

  it("draws figures outside 0 to 100 at the edge and leaves out those that are no numbers", () => {
    const geometry = quotaChartGeometry([bar(0, Number.NaN), bar(1, 140), bar(2, -15)], [], 400);
    expect(geometry.values).toEqual([null, 100, 0]);
    const svg = quotaChartSvg(geometry, "#d97757");
    expect(findSvgIconProblem(svg)).toBeNull();
    expect(svg).not.toContain("NaN");
  });

  it("carries the last reading up to a reset and starts a new line there", () => {
    const bars = [bar(0, 50), bar(1, 15), bar(2, 98), bar(3, 80)];
    const resets = [quotaReset(BASE + 2 * HALF_DAY + 2 * HOUR, "scheduled", 15)];
    expect(resetMarkerIndices(bars, resets)).toEqual([2]);
    const geometry = quotaChartGeometry(bars, resets, 300);
    expect(geometry.runs).toHaveLength(2);
    expect(drawn(geometry.runs)[0]).toEqual([
      [0, 50],
      [1, 15],
      [2, 15],
    ]);
    expect(findSvgIconProblem(quotaChartSvg(geometry, "#d97757"))).toBeNull();
  });

  it("fills a gap after a reset with the full allowance, without a line across the reset", () => {
    const reset = { ...bar(2, null), hasReset: true };
    const geometry = quotaChartGeometry(
      [bar(0, 92), bar(1, null), reset, bar(3, null), bar(4, 98)],
      [],
      400,
    );
    expect(
      geometry.slots.map((slot) => (slot.kind === "empty" ? null : [slot.kind, slot.remainingPct])),
    ).toEqual([
      ["observed", 92],
      ["estimated", 92],
      ["estimated", 100],
      ["estimated", 100],
      ["observed", 98],
    ]);
    expect(drawn(geometry.estimatedRuns)).toEqual([
      [
        [0, 92],
        [1, 92],
        [2, 92],
      ],
      [
        [2, 100],
        [3, 100],
        [4, 98],
      ],
    ]);
    expect(findSvgIconProblem(quotaChartSvg(geometry, "#7c6bf5"))).toBeNull();
  });

  it("leaves out Reset labels that would run into each other or past the edge", () => {
    const labels = (resetIndices: number[], compact: boolean) =>
      resetLabelPlacements({
        resetIndices,
        count: 60,
        mode: "line",
        xs: Array.from({ length: 60 }, (_, i) => (i / 59) * 600),
        plotWidth: compact ? 500 : 600,
        compact,
      });
    const wide = labels([5, 7, 18, 20, 58, 59], false);
    expect(wide.map(({ index }) => index)).toEqual([5, 18, 58]);
    expect(wide[2]?.leftPx).toBe(600 - 36);
    expect(labels([5, 22, 44], true).map(({ index }) => index)).toEqual([5]);
  });

  it("goes by the strongest reason of a reset and names reasons only once they differ", () => {
    const bars = [
      bar(0, 60),
      bar(1, 100, "scheduled"),
      bar(2, 100, "rebound"),
      {
        ...bar(3, 100, "scheduled"),
        resetReasons: ["scheduled", "rebound", "credit_redeemed"] satisfies QuotaResetReason[],
      },
    ];
    const reasons = resetReasonByBucket(bars, [quotaReset(BASE + HOUR, "rebound", 20)]);
    expect([...reasons]).toEqual([
      [0, "rebound"],
      [1, "scheduled"],
      [2, "rebound"],
      [3, "credit_redeemed"],
    ]);
    expect(presentResetReasons(reasons)).toEqual(["scheduled", "rebound", "credit_redeemed"]);
    expect(presentResetReasons(resetReasonByBucket(bars.slice(0, 2)))).toEqual([]);
  });

  it.each([
    ["light", theme],
    ["dark", darkTheme],
  ])("keeps every provider's line visible on the %s theme", (_, { colors }) => {
    for (const color of Object.values(providerColors({ colors }))) {
      const line = ensureChartContrast(color, colors.surface0, colors.foreground);
      expect(contrastRatio(line, colors.surface0)).toBeGreaterThanOrEqual(3);
    }
  });
});

describe("the chart of the current cycle", () => {
  const START = Date.parse("2026-12-20T13:00:00Z");
  const COLORS = {
    series: "#d97757",
    foreground: "#111111",
    warning: "#d97706",
    surface: "#ffffff",
    bonus: theme.colors.statusSuccess,
    credit: theme.colors.accent,
  };
  const chart = (
    usedPercent: number,
    overrides: Partial<Parameters<typeof cycleChartGeometry>[0]> = {},
    window: Partial<LimitWindow> = {},
  ) => {
    const resetsAt = iso(START + 5 * HOUR);
    const geometry = cycleChartGeometry({
      bars: [],
      resets: [],
      member: {
        account: limitAccount(),
        window: { ...SESSION, usedPercent, resetsAt, ...window },
        refillPercent: 100,
      },
      nowMs: NOW,
      width: 400,
      height: 136,
      displayMode: "remaining",
      ...overrides,
    })!;
    const svg = cycleChartSvg(geometry, COLORS);
    expect(findSvgIconProblem(svg)).toBeNull();
    expect(svg).not.toContain("NaN");
    const ahead = geometry.slots.filter(({ isFuture }) => isFuture);
    return { geometry, svg, future: ahead.map((slot) => slot.projectedRemainingPct) };
  };
  const reading = (minutes: number, remainingPct: number, reset?: QuotaResetReason) =>
    bucket(START + minutes * MINUTE, remainingPct, 10 * MINUTE, reset);

  it("shows usage ahead of pace running out before the reset", () => {
    const { geometry, future } = chart(62, {
      bars: [reading(0, 96), reading(10, 88), reading(80, 54)],
      resets: [quotaReset(START + 15 * MINUTE, "credit_redeemed", 88, { afterRemainingPct: 96 })],
    });
    expect(geometry).toMatchObject({
      paceNowRemainingPct: 50,
      aheadOfPacePct: 12,
      projection: { kind: "runs_out" },
      reboundMarkers: [{ reason: "credit_redeemed" }],
    });
    expect(geometry.gapSegments).not.toEqual([]);
    const past = geometry.slots.filter(({ isFuture }) => !isFuture);
    expect(past.some(({ aheadOfPace }) => aheadOfPace)).toBe(true);
    expect(past.every((slot) => slot.projectedRemainingPct === null)).toBe(true);
    expect(future[0]).toBeGreaterThan(0);
    expect(future.at(-1)).toBe(0);
  });

  it("shows what a slow burn leaves over", () => {
    const { geometry, future } = chart(20, { displayMode: "used" });
    expect(geometry.projection).toMatchObject({ kind: "headroom", projectedRemainingPct: 60 });
    expect(future[0]).toBeLessThan(80);
    expect(future.at(-1)).toBeGreaterThanOrEqual(60);
  });

  it("colors an early reset and a redeemed credit apart", () => {
    const { geometry, svg } = chart(30, {
      bars: [reading(0, 80), reading(40, 100, "rebound"), reading(90, 100, "credit_redeemed")],
      resets: [
        quotaReset(START + 45 * MINUTE, "rebound", 40),
        quotaReset(START + 95 * MINUTE, "credit_redeemed", 30),
      ],
    });
    expect(geometry.reboundMarkers.map(({ reason }) => reason)).toEqual([
      "rebound",
      "credit_redeemed",
    ]);
    expect(svg).toContain(`stroke="${COLORS.bonus}"`);
    expect(svg).toContain(`stroke="${COLORS.credit}"`);
  });

  it("puts the slot of the present time on the Now line, which is as high as the plot", () => {
    const nowMs = Date.parse("2026-12-20T21:55:00Z");
    const { geometry, svg } = chart(
      93,
      { nowMs, width: 500 },
      {
        kind: "weekly",
        windowDurationMins: 7 * 24 * 60,
        resetsAt: "2026-12-23T18:00:00Z",
      },
    );
    const { nowX, slots } = geometry;
    const slot = slots[cycleSlotIndexAt(nowX, geometry)!]!;
    expect(slot.startMs <= nowMs && nowMs < slot.endMs).toBe(true);
    expect(slot.x).toBe(nowX);
    const x = Math.round(nowX * 10) / 10;
    expect(svg).toContain(`d="M${x},0 L${x},136"`);
  });

  it("sums up a cycle that ended: what was left or used, or how early it was used up", () => {
    const bars = Array.from({ length: 28 }, (_, i) => bar(i, i < 12 ? 40 : i < 14 ? 0 : 90));
    const end = BASE + 14 * HALF_DAY;
    const summary = (left: number, mode: "remaining" | "used") =>
      multiCycleResetSummaries(
        bars,
        [quotaReset(end + HOUR, "scheduled", left, { previousResetsAtMs: end })],
        mode,
      ).get(14);
    expect(summary(31, "remaining")).toBe("31% unused");
    expect(summary(31, "used")).toBe("69% used");
    expect(summary(0, "used")).toBe("hit 0 · 1d 1h early");
  });
});
