import { findSvgIconProblem, type PluginTheme } from "@getpaseo/plugin";
import { describe, expect, it } from "vitest";
import type { AntigravityLoginLimits } from "../shared/contracts/antigravityLimits.js";
import type { QuotaBarPoint, QuotaResetEvent, QuotaWindowSeries } from "../shared/contracts/quota.js";
import type { AccountResetCredits } from "../shared/resetCredits.js";
import { antigravityTarget, updateAntigravityLogins, withAntigravityLogins } from "./antigravityLogins.js";
import {
  cycleChartGeometry,
  cycleChartSvg,
  cycleSlotIndexAt,
  multiCycleResetSummaries,
} from "./cycleChart.js";
import { knownProvider } from "../shared/contracts/quotaSnapshots.js";
import { vibeListedUsage } from "../shared/mistralVibe.fixtures.js";
import { ALL_PROVIDERS } from "./aggregate.js";
import { sessionsKnown } from "./breakdown.js";
import { NO_FILTER } from "./screenFilter.js";
import { UsagePreferencesSchema } from "./usagePreferences.js";
import { limitAccounts } from "./limitAccounts.js";
import { hatchSvg, hatchWidthPercent, paceMark } from "./limitBar.js";
import { limitsModel, poolBarLayout } from "./limitCards.js";
import {
  collectLimitPools,
  elapsedShare,
  paceOf,
  remainingPercent,
  resetCountdown,
  type LimitAccount,
  type LimitPool,
  type LimitPoolWindow,
  type LimitWindow,
} from "./limits.js";
import {
  contrastRatio,
  presentResetReasons,
  quotaChartGeometry,
  quotaChartSvg,
  resetLabelPlacements,
  resetMarkerIndices,
  resetReasonByBucket,
  resetReasonVisual,
} from "./quotaChart.js";
import { redactedPlaceholder, sensitiveParts } from "./redaction.js";
import { accountEmail, withResetCredits } from "./resetCredits.js";
import type { ProviderUsage } from "./usageReports.js";
import {
  accountChipLabel,
  accountLineColors,
  matchWindowHistory,
  mergePassiveCodexBackfill,
} from "./windowHistory.js";

const NOW = Date.parse("2026-09-03T12:00:00.000Z");
const HOUR = 3_600_000;
const BASE = Date.parse("2026-12-10T00:00:00Z");

const LIGHT_THEME: PluginTheme = {
  colors: {
    surface0: "#ffffff",
    surface1: "#f5f5f5",
    surface2: "#e8e8e8",
    border: "#d0d0d0",
    foreground: "#111111",
    foregroundMuted: "#666666",
    accent: "#6b4ce6",
    accentForeground: "#ffffff",
    statusSuccess: "#15803d",
    statusWarning: "#b45309",
    statusDanger: "#b91c1c",
  },
};

const DARK_THEME: PluginTheme = {
  colors: {
    surface0: "#111318",
    surface1: "#181b22",
    surface2: "#222631",
    border: "#303542",
    foreground: "#f4f6fa",
    foregroundMuted: "#9aa3b2",
    accent: "#7c6bf5",
    accentForeground: "#ffffff",
    statusSuccess: "#4ade80",
    statusWarning: "#fbbf24",
    statusDanger: "#f87171",
  },
};

const WEEKLY_WINDOW = {
  id: "weekly",
  label: "Weekly",
  usedPct: 25,
  resetsAt: "2026-12-26T00:00:00Z",
  durationSeconds: 7 * 24 * 3600,
};

function usage(overrides: Partial<ProviderUsage> = {}): ProviderUsage {
  return {
    providerId: "claude",
    displayName: "Claude (me@example.com)",
    sourceLabel: "Claude",
    status: "available",
    planLabel: "Max",
    fetchedAt: "2026-12-20T06:00:00Z",
    windows: [],
    error: null,
    ...overrides,
  };
}

function makeBar(
  index: number,
  remainingPct: number | null,
  overrides: Partial<QuotaBarPoint> = {},
): QuotaBarPoint {
  return {
    bucketStartMs: BASE + index * 12 * HOUR,
    bucketEndMs: BASE + (index + 1) * 12 * HOUR,
    remainingPct,
    minRemainingPct: remainingPct,
    maxRemainingPct: remainingPct,
    sampleCount: remainingPct === null ? 0 : 1,
    hasReset: false,
    resetReasons: [],
    ...overrides,
  };
}

function makeSeries(overrides: Partial<QuotaWindowSeries>): QuotaWindowSeries {
  return {
    provider: "codex",
    accountKey: "me@example.com",
    accountLabel: "me@example.com",
    planLabel: "Pro",
    windowId: "weekly",
    windowLabel: "Weekly",
    durationSeconds: 7 * 24 * 3600,
    currentRemainingPct: 80,
    historyThroughMs: Date.parse("2026-12-19T12:00:00Z"),
    mostRecentResetAtMs: null,
    mostRecentResetReason: null,
    mostRecentResetObserved: false,
    nextResetAtMs: Date.parse("2026-12-25T12:00:00Z"),
    bars: [makeBar(0, 90), makeBar(1, 80)],
    resets: [],
    ...overrides,
  };
}

describe("limits accounts, balances, logins, and credits", () => {
  it("builds ordered accounts, coexisting balances, balance-only cards, problems, and sanitizes non-finite numbers", () => {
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
    const read = limitAccounts([
      usage({
        providerId: "pi",
        displayName: "Pi (API)",
        windows: [],
        balances: [
          {
            id: "credits",
            label: "Credits",
            used: Number.NaN,
            remaining: Number.POSITIVE_INFINITY,
            limit: 100,
            unit: "credits",
          },
        ],
      }),
      usage({ providerId: "claude", windows: [WEEKLY_WINDOW], balances: [balance] }),
      usage({ providerId: "codex", displayName: "Codex", windows: [WEEKLY_WINDOW] }),
      usage({ providerId: "kimi", displayName: "Kimi", windows: [WEEKLY_WINDOW] }),
      usage({ providerId: "kilo", displayName: "Kilo Code", windows: [WEEKLY_WINDOW] }),
      usage({ providerId: "omp", displayName: "OMP", windows: [WEEKLY_WINDOW] }),
      usage({ status: "error", error: "Login rejected", displayName: "Claude (bad@x.com)" }),
    ]);

    expect(read.accounts.map((a) => a.driver)).toEqual(["codex", "claude", "omp", "kilo", "kimi"]);
    expect(knownProvider("omp")).toBe("omp");
    expect(knownProvider("token-tally-omp")).toBe("omp");
    expect(knownProvider("oh-my-pi")).toBe("omp");
    expect(knownProvider("compatible")).toBeNull();
    expect(knownProvider("composer")).toBeNull();
    expect(read.accounts[1]?.balances).toEqual([{ ...balance, resetsAt: null }]);
    expect(read.balances).toHaveLength(1);
    expect(read.balances[0]?.balances?.[0]).toMatchObject({
      used: null,
      remaining: null,
      limit: 100,
    });
    expect(read.problems).toEqual([
      expect.objectContaining({ status: "error", message: "Login rejected" }),
    ]);
  });

  it("enriches Paseo bare Antigravity reports without duplicating and attaches email even when extra read fails", () => {
    const agyWin = { ...WEEKLY_WINDOW, id: "gemini-weekly", label: "Gemini · Weekly" };
    const agyLogin = (
      overrides: Partial<AntigravityLoginLimits> & { email: string },
    ): AntigravityLoginLimits => ({
      planLabel: null,
      windows: [agyWin],
      fetchedAt: "2026-12-20T06:00:00Z",
      error: null,
      ...overrides,
    });

    const main = agyLogin({ email: "main@example.com", isDefault: true });
    const other = agyLogin({ email: "alt@example.com", isDefault: false });
    const old = { ...other, windows: [] };
    expect(updateAntigravityLogins([main, old], [other], other.email)).toEqual([main, other]);
    const unnamed = ["left", "right"].map((reportId) =>
      usage({ providerId: "antigravity", displayName: "Antigravity", reportId }),
    );
    expect(antigravityTarget(unnamed, "left")).toBeUndefined();
    const merged = withAntigravityLogins(
      [
        usage({
          providerId: "antigravity",
          displayName: "Antigravity",
          sourceLabel: "Antigravity",
          fetchedAt: "2026-12-20T05:00:00Z",
          windows: [{ ...agyWin, usedPct: 10 }],
        }),
      ],
      [main, other],
    );
    expect(merged.map((m) => m.displayName)).toEqual([
      "Antigravity (main@example.com)",
      "Antigravity (alt@example.com)",
    ]);
    expect(merged[0]?.windows[0]?.usedPct).toBe(25);

    const errored = withAntigravityLogins(
      [
        usage({
          providerId: "antigravity",
          displayName: "Antigravity",
          sourceLabel: "Antigravity",
          windows: [{ ...agyWin, usedPct: 33 }],
        }),
      ],
      [agyLogin({ email: "main@example.com", isDefault: true, windows: [], fetchedAt: null, error: "timeout" })],
    );
    expect(errored).toHaveLength(1);
    expect(errored[0]?.displayName).toBe("Antigravity (main@example.com)");
    expect(errored[0]?.windows[0]?.usedPct).toBe(33);

    const withAllEmails = withAntigravityLogins(
      [
        usage({
          providerId: "antigravity",
          displayName: "Antigravity",
          sourceLabel: "Antigravity",
          fetchedAt: "2026-12-20T05:00:00Z",
          windows: [{ ...agyWin, usedPct: 0 }],
        }),
        usage({
          providerId: "antigravity",
          displayName: "Antigravity (main@example.com)",
          sourceLabel: "Antigravity",
          fetchedAt: "2026-12-20T06:00:00Z",
          windows: [{ ...agyWin, usedPct: 31 }],
        }),
        usage({
          providerId: "antigravity",
          displayName: "Antigravity (alt@example.com)",
          sourceLabel: "Antigravity",
          fetchedAt: "2026-12-20T06:00:00Z",
          windows: [{ ...agyWin, usedPct: 0 }],
        }),
      ],
      [
        agyLogin({ email: "main@example.com", isDefault: true, windows: [{ ...agyWin, usedPct: 31 }] }),
        agyLogin({ email: "alt@example.com", isDefault: false, windows: [{ ...agyWin, usedPct: 0 }] }),
      ],
    );
    expect(withAllEmails.map((m) => m.displayName)).toEqual([
      "Antigravity (main@example.com)",
      "Antigravity (alt@example.com)",
    ]);
    expect(withAllEmails[0]?.windows[0]?.usedPct).toBe(31);

    const bareNewerThanEmail = withAntigravityLogins(
      [
        usage({
          providerId: "antigravity",
          displayName: "Antigravity",
          sourceLabel: "Antigravity",
          fetchedAt: "2026-12-20T07:00:00Z",
          windows: [{ ...agyWin, usedPct: 40 }],
        }),
        usage({
          providerId: "antigravity",
          displayName: "Antigravity (main@example.com)",
          sourceLabel: "Antigravity",
          fetchedAt: "2026-12-20T05:00:00Z",
          windows: [{ ...agyWin, usedPct: 10 }],
        }),
      ],
      [
        agyLogin({ email: "main@example.com", isDefault: true, windows: [{ ...agyWin, usedPct: 25 }] }),
        agyLogin({ email: "alt@example.com", isDefault: false, windows: [{ ...agyWin, usedPct: 0 }] }),
      ],
    );
    expect(bareNewerThanEmail.map((m) => m.displayName)).toEqual([
      "Antigravity (main@example.com)",
      "Antigravity (alt@example.com)",
    ]);
    expect(bareNewerThanEmail[0]?.windows[0]?.usedPct).toBe(40);

    const claudeReport = usage({ providerId: "claude", displayName: "Claude", sourceLabel: "Claude" });
    const unknownAgy = usage({
      providerId: "antigravity",
      displayName: "Antigravity (other@example.com)",
      sourceLabel: "Antigravity",
    });
    const soleLogin = [agyLogin({ email: "only@example.com", windows: [{ ...agyWin, usedPct: 50 }] })];
    expect(withAntigravityLogins([claudeReport], [])).toEqual([claudeReport]);
    expect(withAntigravityLogins([claudeReport, unknownAgy], soleLogin).map((m) => m.displayName)).toEqual([
      "Claude",
      "Antigravity (other@example.com)",
      "Antigravity (only@example.com)",
    ]);
    // Without isDefault across multiple logins, bare Antigravity must not be mislabeled as alt.
    const ambiguous = withAntigravityLogins(
      [
        usage({ providerId: "antigravity", displayName: "Antigravity", sourceLabel: "Antigravity" }),
        usage({
          providerId: "antigravity",
          displayName: "Antigravity (main@example.com)",
          sourceLabel: "Antigravity",
        }),
      ],
      [agyLogin({ email: "main@example.com" }), agyLogin({ email: "alt@example.com" })],
    );
    expect(ambiguous.map((m) => m.displayName)).toEqual([
      "Antigravity",
      "Antigravity (main@example.com)",
      "Antigravity (alt@example.com)",
    ]);
    // A sole login explicitly marked isDefault: false must not absorb a bare report.
    const soleNonDefault = withAntigravityLogins(
      [
        usage({
          providerId: "antigravity",
          displayName: "Antigravity",
          sourceLabel: "Antigravity",
          fetchedAt: "2026-12-20T05:00:00Z",
          windows: [{ ...agyWin, usedPct: 10 }],
        }),
      ],
      [agyLogin({ email: "alt@example.com", isDefault: false, windows: [{ ...agyWin, usedPct: 50 }] })],
    );
    expect(soleNonDefault.map((m) => m.displayName)).toEqual([
      "Antigravity",
      "Antigravity (alt@example.com)",
    ]);

    // Multiple bare reports can represent distinct ANTIGRAVITY_HOME accounts; never collapse them.
    const multipleBare = withAntigravityLogins(
      [
        usage({
          providerId: "antigravity",
          displayName: "Antigravity",
          sourceLabel: "Antigravity",
          fetchedAt: "2026-12-20T05:00:00Z",
          windows: [{ ...agyWin, usedPct: 10 }],
        }),
        usage({
          providerId: "antigravity",
          displayName: "Antigravity",
          sourceLabel: "Antigravity",
          fetchedAt: "2026-12-20T07:00:00Z",
          windows: [{ ...agyWin, usedPct: 45 }],
        }),
      ],
      [agyLogin({ email: "main@example.com", isDefault: true })],
    );
    expect(multipleBare.map((m) => m.displayName)).toEqual([
      "Antigravity",
      "Antigravity",
      "Antigravity (main@example.com)",
    ]);

    // Preserve balances from an older/balance-only bare report when the matched card lacks them.
    const balance = { id: "credits", label: "Credits", remaining: 12, unit: "credits" as const };
    const keptBalances = withAntigravityLogins(
      [
        usage({
          providerId: "antigravity",
          displayName: "Antigravity",
          sourceLabel: "Antigravity",
          fetchedAt: "2026-12-20T04:00:00Z",
          windows: [],
          balances: [balance],
        }),
        usage({
          providerId: "antigravity",
          displayName: "Antigravity (main@example.com)",
          sourceLabel: "Antigravity",
          fetchedAt: "2026-12-20T06:00:00Z",
          windows: [{ ...agyWin, usedPct: 31 }],
        }),
      ],
      [agyLogin({ email: "main@example.com", isDefault: true, windows: [{ ...agyWin, usedPct: 31 }] })],
    );
    expect(keptBalances).toHaveLength(1);
    expect(keptBalances[0]?.balances).toEqual([balance]);
    expect(keptBalances[0]?.windows[0]?.usedPct).toBe(31);
  });

  it("matches reset credits by provider/email and masks PII emails deterministically", () => {
    const mk = (driver: string, displayName: string, email?: string): LimitAccount => ({
      key: `${driver}:${displayName}`,
      driver,
      providerLabel: driver,
      displayName,
      email,
      plan: undefined,
      planLabel: undefined,
      source: undefined,
      checkedAt: "",
      windows: [],
    });
    const cr = (provider: "claude" | "codex", email: string | null, availableCount: number): AccountResetCredits => ({
      provider,
      email,
      availableCount,
      options: [],
    });

    expect(accountEmail("Claude (Me@Example.com)")).toBe("me@example.com");
    const matched = withResetCredits(
      [mk("claude", "Claude (a@x.com)", "a@x.com"), mk("claude", "Claude (b@x.com)", "b@x.com")],
      [cr("claude", "B@x.com", 2)],
    );
    expect(matched.map((a) => a.resetCredits?.availableCount)).toEqual([undefined, 2]);

    expect(redactedPlaceholder("me@example.com")).not.toContain("me@example.com");
    expect(sensitiveParts("Claude (Me@X.com)")).toEqual([
      { text: "Claude (", sensitive: false },
      { text: "Me@X.com", sensitive: true },
      { text: ")", sensitive: false },
    ]);
  });
});

describe("a Claude login whose saved token expired", () => {
  const now = Date.parse("2026-09-03T12:00:00.000Z");
  const message = (
    machine: string,
    configDir: string | null,
    { windows = false, expiresAt = "2026-09-02T12:00:00.000Z" } = {},
  ) => {
    const login = {
      email: "me@example.com",
      planLabel: null,
      windows: [],
      fetchedAt: null,
      error: { expiresAt, configDir, windows },
    };
    const model = limitsModel([], new Set(["claude"]), now, undefined, [login], [], machine);
    return model.problems[0]?.message;
  };

  it.each([
    [
      "the default home",
      message("laptop-wsl", null),
      "The token saved on laptop-wsl expired 1d ago; the account is not signed out. Run `claude` there once to refresh it.",
    ],
    [
      "another home",
      message("laptop-wsl", "~/.claude.work"),
      "The token saved on laptop-wsl for ~/.claude.work expired 1d ago; the account is not signed out. Run `CLAUDE_CONFIG_DIR=~/.claude.work claude` there once to refresh it.",
    ],
    [
      "a Windows host",
      message("desktop", "~\\.claude.work", { windows: true }),
      "The token saved on desktop for ~\\.claude.work expired 1d ago; the account is not signed out. Run `claude` there once with CLAUDE_CONFIG_DIR set to that directory to refresh it.",
    ],
    [
      "an unnamed host and unreadable date",
      message(" ", null, { expiresAt: "" }),
      "The token saved on this machine expired; the account is not signed out. Run `claude` there once to refresh it.",
    ],
  ])("says where the token is and how to refresh it: %s", (_, actual, expected) => {
    expect(actual).toBe(expected);
  });

  it("quotes a directory the shell would split, leaving ~ to expand", () => {
    expect(message("laptop", "~/Claude's homes/work")).toContain(
      "`CLAUDE_CONFIG_DIR=~/'Claude'\\''s homes/work' claude`",
    );
    expect(message("laptop", "/srv/claude homes")).toContain(
      "`CLAUDE_CONFIG_DIR='/srv/claude homes' claude`",
    );
  });
});

describe("pace, projections, bar geometry, and window history matching", () => {
  it("computes pace, runsOutInMs, countdowns, and Paseo-safe hatch SVGs", () => {
    const win: LimitWindow = {
      id: "five_hour",
      kind: "session",
      label: "Session",
      usedPercent: 75,
      windowDurationMins: 300,
      resetsAt: "2026-09-03T14:00:00.000Z",
    };
    expect(elapsedShare(win, NOW)).toBeCloseTo(0.6);
    expect(paceOf(win, NOW)).toBe("ahead");
    expect(paceOf({ ...win, usedPercent: 62 }, NOW)).toBe("on");
    expect(remainingPercent({ usedPercent: 33.6 })).toBe(66);
    expect(resetCountdown({ resetsAt: "2026-09-03T12:01:00.000Z" }, NOW)).toEqual({
      kind: "in",
      ms: 60_000,
    });

    const acct: LimitAccount = {
      key: "fast",
      driver: "claude",
      providerLabel: "Claude",
      displayName: "fast",
      email: undefined,
      plan: undefined,
      planLabel: undefined,
      source: undefined,
      checkedAt: "2026-09-03T11:00:00.000Z",
      windows: [win],
    };
    const [row] = collectLimitPools([acct], NOW)[0]!.windows;
    expect(row?.runsOutInMs).toBe(60 * 60_000);

    expect(paceMark(40, 200)).toEqual({ at: 80, gapStart: 77, gapEnd: 83 });
    expect(paceMark(50, 5)).toBeNull();
    expect(hatchWidthPercent(31, 69, true)).toBe(69);
    expect(findSvgIconProblem(hatchSvg(1024, 32, "#d97757"))).toBeNull();

    const makeMember = (idx: number): LimitAccount => ({
      ...acct,
      key: `acct-${idx}`,
      displayName: `Account ${idx}`,
    });
    const threePool = collectLimitPools([makeMember(1), makeMember(2), makeMember(3)], NOW)[0]!
      .windows[0]!;
    // All 3 fit on 1 row at 500px (compact) and 700px (roomy).
    const wide3 = poolBarLayout(threePool, 500);
    expect(wide3.columnsPerRow).toBe(3);
    expect(wide3.rows).toHaveLength(1);
    expect(wide3.legend).toHaveLength(3);
    const roomy3 = poolBarLayout(threePool, 700);
    expect(roomy3.roomy).toBe(true);
    expect(roomy3.columnsPerRow).toBe(3);
    expect(roomy3.legend).toEqual([]);
    // Unmeasured width (0) stays on one row with no legend until layout fires.
    expect(poolBarLayout(threePool, 0).columnsPerRow).toBe(3);
    expect(poolBarLayout(threePool, 0).legend).toEqual([]);
    // At 340px only 2 would fit; stack all 3 vertically (1 per row) instead of a 2+1 orphan wrap.
    const narrow3 = poolBarLayout(threePool, 340);
    expect(narrow3.columnsPerRow).toBe(1);
    expect(narrow3.rows).toHaveLength(3);
    expect(narrow3.rows.every((r) => r.length === 1)).toBe(true);
    // 2 accounts still fit side-by-side at 340px, and stack when below 2*min+gap.
    const twoPool = collectLimitPools([makeMember(1), makeMember(2)], NOW)[0]!.windows[0]!;
    expect(poolBarLayout(twoPool, 340).columnsPerRow).toBe(2);
    expect(poolBarLayout(twoPool, 240).columnsPerRow).toBe(1);
  });

  it("matches window history across IDs/durations, merges single-account passive backfill safely, and ensures line contrast", () => {
    const acct: LimitAccount = {
      key: "codex:me@example.com",
      driver: "codex",
      providerLabel: "Codex",
      displayName: "Codex (me@example.com)",
      email: "me@example.com",
      plan: undefined,
      planLabel: undefined,
      source: undefined,
      checkedAt: "2026-12-19T12:00:00Z",
      windows: [],
    };
    const sessionMembers = [
      {
        account: acct,
        window: { id: "slot-a", kind: "session" as const, label: "Session", usedPercent: 10, windowDurationMins: 300 },
        refillPercent: 10,
      },
    ];
    const sessionWindow: LimitPoolWindow = {
      id: "session",
      kind: "session",
      label: "Session",
      members: sessionMembers,
      columns: sessionMembers,
      remainingPercent: 90,
      usedPercent: 10,
      pace: "on",
      runsOutInMs: null,
      resets: [],
    };
    const pool: LimitPool = { driver: "codex", label: "Codex", accounts: [acct], windows: [] };
    const matched = matchWindowHistory(pool, sessionWindow, [
      makeSeries({ windowId: "codex:spark", windowLabel: "Spark · 5h" }),
      makeSeries({ windowId: "primary", durationSeconds: 5 * 3600 }),
    ]);
    expect(matched[0]?.series?.windowId).toBe("primary");

    const local = makeSeries({
      accountKey: "codex-passive", accountLabel: "Local history", windowId: "primary", durationSeconds: 18000,
    });
    expect(matchWindowHistory(pool, sessionWindow, [local])[0]?.series).toBe(local);
    expect(matchWindowHistory(pool, sessionWindow, [local], 2)[0]?.series).toBeNull();
    expect(matchWindowHistory(pool, sessionWindow, [local], null)[0]?.series).toBeNull();
    for (const key of ["codex-passive:work", "work@example.com"]) {
      const other = makeSeries({ accountKey: key, accountLabel: key });
      expect(matchWindowHistory(pool, sessionWindow, [local, other])[0]?.series).toBeNull();
    }

    const resetAt = Date.parse("2026-12-18T00:00:00Z");
    const resetEvent: QuotaResetEvent = {
      provider: "codex",
      accountKey: "me@example.com",
      windowId: "weekly",
      detectedAtMs: resetAt,
      previousResetsAtMs: null,
      newResetsAtMs: null,
      beforeRemainingPct: 20,
      afterRemainingPct: 100,
      reason: "scheduled",
    };
    const merged = mergePassiveCodexBackfill(
      makeSeries({ planLabel: null, resets: [resetEvent] }),
      makeSeries({
        accountKey: "codex-passive",
        planLabel: "Pro 100",
        resets: [{ ...resetEvent, accountKey: "codex-passive", detectedAtMs: resetAt + 15_000 }],
      }),
    );
    expect(merged.planLabel).toBe("Pro 100");
    expect(merged.resets).toHaveLength(1);

    for (const theme of [LIGHT_THEME, DARK_THEME]) {
      const colors = accountLineColors("claude", 3, theme);
      expect(new Set(colors).size).toBe(3);
      for (const color of colors) {
        expect(contrastRatio(color, theme.colors.surface0) ?? 0).toBeGreaterThanOrEqual(3);
      }
    }
  });

  it("builds Paseo-safe quota chart SVGs with NaN guards, cross-reset horizontal carry, and non-overlapping Reset labels", () => {
    const guarded = quotaChartGeometry(
      [makeBar(0, Number.NaN), makeBar(1, 140), makeBar(2, -15), makeBar(3, 50)],
      [],
      400,
    );
    expect(guarded.values).toEqual([null, 100, 0, 50]);
    const guardedSvg = quotaChartSvg(guarded, "#d97757");
    expect(findSvgIconProblem(guardedSvg)).toBeNull();
    expect(guardedSvg).not.toContain("NaN");

    const bars = [makeBar(0, 50), makeBar(1, 15), makeBar(2, 98), makeBar(3, 80)];
    const event: QuotaResetEvent = {
      provider: "claude",
      accountKey: "acct-1",
      windowId: "weekly",
      detectedAtMs: BASE + 2 * 12 * HOUR + 2 * HOUR,
      reason: "scheduled",
      beforeRemainingPct: 15,
      afterRemainingPct: 98,
      previousResetsAtMs: null,
      newResetsAtMs: null,
    };
    expect(resetMarkerIndices(bars, [event])).toEqual([2]);
    const geom = quotaChartGeometry(bars, [event], 300);
    expect(geom.runs).toHaveLength(2);
    expect(geom.runs[0]?.points.map((p) => [p.index, p.remainingPct])).toEqual([
      [0, 50],
      [1, 15],
      [2, 15],
    ]);
    expect(findSvgIconProblem(quotaChartSvg(geom, "#d97757"))).toBeNull();

    // Post-reset empty gap (observed -> estimated -> Reset + empty -> observed) fills at 100% without bridging across the reset.
    const gapBars = [
      makeBar(0, 92),
      makeBar(1, null),
      makeBar(2, null, { hasReset: true }),
      makeBar(3, null),
      makeBar(4, 98),
    ];
    const gapGeom = quotaChartGeometry(gapBars, [], 400);
    expect(gapGeom.slots.map((s) => (s.kind === "empty" ? "empty" : `${s.kind}:${s.remainingPct}`))).toEqual([
      "observed:92",
      "estimated:92",
      "estimated:100",
      "estimated:100",
      "observed:98",
    ]);
    expect(gapGeom.estimatedRuns).toHaveLength(2);
    expect(gapGeom.estimatedRuns[0]?.points.map((p) => [p.index, p.remainingPct])).toEqual([
      [0, 92],
      [1, 92],
      [2, 92],
    ]);
    expect(gapGeom.estimatedRuns[1]?.points.map((p) => [p.index, p.remainingPct])).toEqual([
      [2, 100],
      [3, 100],
      [4, 98],
    ]);
    expect(findSvgIconProblem(quotaChartSvg(gapGeom, "#7c6bf5"))).toBeNull();

    const xs = Array.from({ length: 60 }, (_, i) => (i / 59) * 600);
    const wide = resetLabelPlacements({
      resetIndices: [5, 7, 18, 20, 58, 59],
      count: 60,
      mode: "line",
      xs,
      plotWidth: 600,
    });
    expect(wide.map((p) => p.index)).toEqual([5, 18, 58]);
    expect(wide[2]?.leftPx).toBe(600 - 36);

    const compact = resetLabelPlacements({
      resetIndices: [5, 22, 44],
      count: 60,
      mode: "line",
      xs,
      plotWidth: 500,
      compact: true,
    });
    expect(compact.map((p) => p.index)).toEqual([5]);
  });

  it("computes single-cycle Pace burndown/burn-up geometry, projections, and multi-cycle sawtooth rules", () => {
    const nowMs = Date.parse("2026-12-20T15:30:00Z");
    const cycleStart = Date.parse("2026-12-20T13:00:00Z");
    const cycleEnd = Date.parse("2026-12-20T18:00:00Z");
    const min = 60_000;
    const member = {
      account: {
        key: "a",
        driver: "claude",
        providerLabel: "Claude",
        displayName: "Claude (a@example.com)",
        email: "a@example.com",
        plan: undefined,
        planLabel: undefined,
        source: undefined,
        checkedAt: "2026-12-20T15:30:00Z",
        windows: [],
      },
      window: {
        id: "session",
        kind: "session" as const,
        label: "Session",
        usedPercent: 62,
        resetsAt: new Date(cycleEnd).toISOString(),
        windowDurationMins: 300,
      },
      refillPercent: 100,
    };
    const bars: QuotaBarPoint[] = [
      {
        bucketStartMs: cycleStart,
        bucketEndMs: cycleStart + 10 * min,
        remainingPct: 96,
        minRemainingPct: 96,
        maxRemainingPct: 96,
        sampleCount: 1,
        hasReset: false,
        resetReasons: [],
      },
      {
        bucketStartMs: cycleStart + 10 * min,
        bucketEndMs: cycleStart + 20 * min,
        remainingPct: 88,
        minRemainingPct: 88,
        maxRemainingPct: 88,
        sampleCount: 1,
        hasReset: false,
        resetReasons: [],
      },
      // 60-minute gap before next snapshot -> produces a dashed gap segment
      {
        bucketStartMs: cycleStart + 80 * min,
        bucketEndMs: cycleStart + 90 * min,
        remainingPct: 54,
        minRemainingPct: 54,
        maxRemainingPct: 54,
        sampleCount: 1,
        hasReset: false,
        resetReasons: [],
      },
    ];
    const colors = {
      series: "#d97757",
      foreground: "#111111",
      warning: "#d97706",
      surface: "#ffffff",
    };

    const geom = cycleChartGeometry({
      bars,
      resets: [
        {
          provider: "claude",
          accountKey: "a",
          windowId: "session",
          detectedAtMs: cycleStart + 15 * min,
          reason: "credit_redeemed",
          beforeRemainingPct: 88,
          afterRemainingPct: 96,
          previousResetsAtMs: null,
          newResetsAtMs: null,
        },
      ],
      member,
      nowMs,
      width: 400,
      height: 136,
      displayMode: "remaining",
    });
    expect(geom).not.toBeNull();
    expect(geom!.paceNowRemainingPct).toBe(50);
    expect(geom!.aheadOfPacePct).toBe(12);
    expect(geom!.reboundMarkers).toHaveLength(1);
    expect(geom!.gapSegments.length).toBeGreaterThanOrEqual(1);
    expect(geom!.projection?.kind).toBe("runs_out");
    expect(geom!.slots.some((s) => s.isFuture)).toBe(true);
    expect(geom!.slots.some((s) => !s.isFuture && s.aheadOfPace)).toBe(true);
    expect(geom!.slots.every((s) => s.isFuture || s.projectedRemainingPct === null)).toBe(true);
    const runsOutFuture = geom!.slots.filter((s) => s.isFuture);
    expect(runsOutFuture[0]?.projectedRemainingPct).toBeGreaterThan(0);
    expect(runsOutFuture[runsOutFuture.length - 1]?.projectedRemainingPct).toBe(0);
    const svg = cycleChartSvg(geom!, colors);
    expect(findSvgIconProblem(svg)).toBeNull();
    expect(svg).not.toContain("NaN");

    // Slow burn in "used" mode produces a headroom projection instead of runs_out.
    const slowMember = {
      ...member,
      window: { ...member.window, usedPercent: 20 },
    };
    const slowGeom = cycleChartGeometry({
      bars: [],
      resets: [],
      member: slowMember,
      nowMs,
      width: 400,
      height: 136,
      displayMode: "used",
    });
    expect(slowGeom?.projection?.kind).toBe("headroom");
    if (slowGeom?.projection?.kind === "headroom") {
      expect(slowGeom.projection.projectedRemainingPct).toBe(60);
    }
    const headroomFuture = slowGeom!.slots.filter((s) => s.isFuture);
    expect(headroomFuture[0]?.projectedRemainingPct).toBeLessThan(80);
    expect(headroomFuture[headroomFuture.length - 1]?.projectedRemainingPct).toBeGreaterThanOrEqual(
      60,
    );
    expect(findSvgIconProblem(cycleChartSvg(slowGeom!, colors))).toBeNull();

    // Multi-cycle reset summaries (without sawtooth Pace diagonals)
    const weeklyBars = Array.from({ length: 28 }, (_, i) => {
      if (i === 12 || i === 13) return makeBar(i, 0);
      return makeBar(i, i < 14 ? 40 : 90);
    });
    const weeklyReset: QuotaResetEvent = {
      provider: "claude",
      accountKey: "a",
      windowId: "weekly",
      detectedAtMs: BASE + 14 * 12 * HOUR + HOUR,
      reason: "scheduled",
      beforeRemainingPct: 31,
      afterRemainingPct: 100,
      previousResetsAtMs: BASE + 14 * 12 * HOUR,
      newResetsAtMs: BASE + 28 * 12 * HOUR,
    };
    expect(multiCycleResetSummaries(weeklyBars, [weeklyReset], "remaining").get(14)).toBe(
      "31% unused",
    );
    expect(
      multiCycleResetSummaries(weeklyBars, [{ ...weeklyReset, beforeRemainingPct: 0 }], "used").get(
        14,
      ),
    ).toBe("hit 0 · 1d 1h early");
    expect(multiCycleResetSummaries(weeklyBars, [weeklyReset], "used").get(14)).toBe("69% used");

    // Account chip label disambiguation & masking
    const acctA = { ...member.account, key: "a", email: "dev@work.io", displayName: "Claude (dev@work.io)" };
    const acctB = { ...member.account, key: "b", email: "dev@home.io", displayName: "Claude (dev@home.io)" };
    const acctC = { ...member.account, key: "c", email: "solo@other.io", displayName: "Claude (solo@other.io)" };
    const all = [acctA, acctB, acctC];
    expect(accountChipLabel({ profileNumber: 1, account: acctA }, all, false)).toBe("dev@work.io");
    expect(accountChipLabel({ profileNumber: 3, account: acctC }, all, false)).toBe("solo");
    expect(accountChipLabel({ profileNumber: 1, account: acctA }, all, true)).toBe("Profile 1");

    // Current cycle slot snaps its hover X to geometry.nowX (even when nowMs is off-center in a 4h slot),
    // cycleSlotIndexAt(nowX) lands on that exact slot, and the SVG Now line spans full plot height [0, height].
    const weeklyCycleStart = Date.parse("2026-12-16T18:00:00Z");
    const weeklyCycleEnd = weeklyCycleStart + 7 * 24 * HOUR;
    const weeklyNowMs = Date.parse("2026-12-20T21:55:00Z"); // 2h55m into a 4h slot (off midpoint)
    const weeklyMember = {
      ...member,
      window: {
        ...member.window,
        id: "weekly",
        label: "Weekly",
        usedPercent: 93,
        windowDurationMins: 7 * 24 * 60,
        resetsAt: new Date(weeklyCycleEnd).toISOString(),
        kind: "weekly" as const,
      },
    };
    const weeklyGeom = cycleChartGeometry({
      bars: [],
      resets: [],
      member: weeklyMember,
      nowMs: weeklyNowMs,
      width: 500,
      height: 136,
      displayMode: "remaining",
    })!;
    const currentIdx = cycleSlotIndexAt(weeklyGeom.nowX, weeklyGeom);
    expect(currentIdx).not.toBeNull();
    const currentSlot = weeklyGeom.slots[currentIdx!]!;
    expect(currentSlot.startMs <= weeklyNowMs && weeklyNowMs < currentSlot.endMs).toBe(true);
    expect(currentSlot.x).toBe(weeklyGeom.nowX);
    const weeklySvg = cycleChartSvg(weeklyGeom, colors);
    const roundedNowX = Math.round(weeklyGeom.nowX * 10) / 10;
    const expectedNowX = Number.isInteger(roundedNowX) ? String(roundedNowX) : roundedNowX.toFixed(1);
    expect(weeklySvg).toContain(`d="M${expectedNowX},0 L${expectedNowX},136"`);
  });

  it("distinguishes scheduled, provider/early, and credit reset reasons across helpers, passive backfill, and cycle SVGs", () => {
    const bars = [
      makeBar(0, 60),
      makeBar(1, 100, { hasReset: true, resetReasons: ["scheduled"] }),
      makeBar(2, 100, { hasReset: true, resetReasons: ["rebound"] }),
      makeBar(3, 100, { hasReset: true, resetReasons: ["scheduled", "rebound", "credit_redeemed"] }),
    ];
    const reasons = resetReasonByBucket(bars, [
      {
        provider: "codex",
        accountKey: "a",
        windowId: "weekly",
        detectedAtMs: bars[0]!.bucketStartMs + HOUR,
        reason: "rebound",
        beforeRemainingPct: 20,
        afterRemainingPct: 100,
        previousResetsAtMs: null,
        newResetsAtMs: null,
      },
    ]);
    expect(reasons.get(0)).toBe("rebound");
    expect(reasons.get(1)).toBe("scheduled");
    expect(reasons.get(2)).toBe("rebound");
    expect(reasons.get(3)).toBe("credit_redeemed");
    expect(presentResetReasons(reasons)).toEqual(["scheduled", "rebound", "credit_redeemed"]);

    const scheduledOnly = resetReasonByBucket([bars[0]!, bars[1]!], []);
    expect(presentResetReasons(scheduledOnly)).toEqual([]);

    expect(resetReasonVisual("scheduled", LIGHT_THEME)).toEqual({
      color: LIGHT_THEME.colors.foregroundMuted,
      shortLabel: "Reset",
      legendLabel: "Scheduled reset",
    });
    expect(resetReasonVisual("rebound", LIGHT_THEME)).toEqual({
      color: LIGHT_THEME.colors.statusSuccess,
      shortLabel: "Bonus",
      legendLabel: "Provider / early reset",
    });
    expect(resetReasonVisual("credit_redeemed", LIGHT_THEME)).toEqual({
      color: LIGHT_THEME.colors.accent,
      shortLabel: "Credit",
      legendLabel: "Reset credit",
    });

    // Passive Codex backfill preserves fallback reset metadata even when the primary bucket is populated.
    const merged = mergePassiveCodexBackfill(
      makeSeries({
        bars: [makeBar(0, 100, { hasReset: false, resetReasons: [] })],
        resets: [],
      }),
      makeSeries({
        accountKey: "codex-passive",
        bars: [makeBar(0, 100, { hasReset: true, resetReasons: ["rebound"] })],
        resets: [],
      }),
    );
    expect(merged.bars[0]?.hasReset).toBe(true);
    expect(merged.bars[0]?.resetReasons).toEqual(["rebound"]);

    // Cycle SVG colors rebound vs credit_redeemed mid-cycle markers distinctly.
    const nowMs = Date.parse("2026-12-20T15:30:00Z");
    const cycleStart = Date.parse("2026-12-20T13:00:00Z");
    const cycleEnd = Date.parse("2026-12-20T18:00:00Z");
    const min = 60_000;
    const member = {
      account: {
        key: "a",
        driver: "codex",
        providerLabel: "Codex",
        displayName: "Codex (a@example.com)",
        email: "a@example.com",
        plan: undefined,
        planLabel: undefined,
        source: undefined,
        checkedAt: "2026-12-20T15:30:00Z",
        windows: [],
      },
      window: {
        id: "session",
        kind: "session" as const,
        label: "Session",
        usedPercent: 30,
        resetsAt: new Date(cycleEnd).toISOString(),
        windowDurationMins: 300,
      },
      refillPercent: 100,
    };
    const geom = cycleChartGeometry({
      bars: [
        {
          bucketStartMs: cycleStart,
          bucketEndMs: cycleStart + 10 * min,
          remainingPct: 80,
          minRemainingPct: 80,
          maxRemainingPct: 80,
          sampleCount: 1,
          hasReset: false,
          resetReasons: [],
        },
        {
          bucketStartMs: cycleStart + 40 * min,
          bucketEndMs: cycleStart + 50 * min,
          remainingPct: 100,
          minRemainingPct: 100,
          maxRemainingPct: 100,
          sampleCount: 1,
          hasReset: true,
          resetReasons: ["rebound"],
        },
        {
          bucketStartMs: cycleStart + 90 * min,
          bucketEndMs: cycleStart + 100 * min,
          remainingPct: 100,
          minRemainingPct: 100,
          maxRemainingPct: 100,
          sampleCount: 1,
          hasReset: true,
          resetReasons: ["credit_redeemed"],
        },
      ],
      resets: [
        {
          provider: "codex",
          accountKey: "a",
          windowId: "session",
          detectedAtMs: cycleStart + 45 * min,
          reason: "rebound",
          beforeRemainingPct: 40,
          afterRemainingPct: 100,
          previousResetsAtMs: null,
          newResetsAtMs: null,
        },
        {
          provider: "codex",
          accountKey: "a",
          windowId: "session",
          detectedAtMs: cycleStart + 95 * min,
          reason: "credit_redeemed",
          beforeRemainingPct: 30,
          afterRemainingPct: 100,
          previousResetsAtMs: null,
          newResetsAtMs: null,
        },
      ],
      member,
      nowMs,
      width: 400,
      height: 136,
      displayMode: "remaining",
    })!;
    expect(geom.reboundMarkers.map((m) => m.reason)).toEqual(["rebound", "credit_redeemed"]);
    const svg = cycleChartSvg(geom, {
      series: "#111111",
      foreground: "#111111",
      warning: "#b45309",
      surface: "#ffffff",
      bonus: LIGHT_THEME.colors.statusSuccess,
      credit: LIGHT_THEME.colors.accent,
    });
    expect(svg).toContain(`stroke="${LIGHT_THEME.colors.statusSuccess}"`);
    expect(svg).toContain(`stroke="${LIGHT_THEME.colors.accent}"`);
    expect(findSvgIconProblem(svg)).toBeNull();
  });
});

describe("Mistral Vibe, a provider with limits and no transcripts", () => {
  it("reads both allowances as monthly windows without inventing a duration", () => {
    const { accounts } = limitAccounts([
      { ...vibeListedUsage, sourceLabel: null, fetchedAt: null, error: null },
    ]);
    expect(
      accounts[0]!.windows.map(({ id, kind, windowDurationMins }) => [id, kind, windowDurationMins]),
    ).toEqual([
      ["monthly", "monthly", undefined],
      ["api_monthly", "monthly", undefined],
    ]);
    expect(ALL_PROVIDERS.has("mistral-vibe" as never)).toBe(false);
  });

  it("keeps a saved filter that hides it, without making project session counts unknown", () => {
    const filter = { ...NO_FILTER, providers: ["mistral-vibe", "grok"] };
    expect(UsagePreferencesSchema.parse({ filter }).filter.providers).toEqual(filter.providers);
    expect(sessionsKnown({ ...NO_FILTER, providers: ["mistral-vibe"] })).toBe(true);
    expect(sessionsKnown(filter)).toBe(false);
  });
});
