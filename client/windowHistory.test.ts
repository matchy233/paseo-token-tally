import type { PluginTheme } from "@getpaseo/plugin";
import { describe, expect, it } from "vitest";
import type { QuotaBarPoint, QuotaWindowSeries } from "../shared/contracts/quota.js";
import type { LimitAccount, LimitPool, LimitPoolWindow } from "./limits.js";
import { contrastRatio } from "./quotaChart.js";
import {
  accountLineColors,
  defaultWindowHistoryDays,
  matchWindowHistory,
  mergePassiveCodexBackfill,
  windowHistoryRangeOptions,
} from "./windowHistory.js";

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

function makeBar(hourOffset: number, remainingPct: number | null, hasReset = false): QuotaBarPoint {
  const start = Date.parse("2026-12-18T00:00:00Z") + hourOffset * 4 * 3600_000;
  return {
    bucketStartMs: start,
    bucketEndMs: start + 4 * 3600_000,
    remainingPct,
    minRemainingPct: remainingPct,
    maxRemainingPct: remainingPct,
    sampleCount: remainingPct === null ? 0 : 1,
    hasReset,
    resetReasons: hasReset ? ["scheduled"] : [],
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

function makeAccount(overrides: Partial<LimitAccount>): LimitAccount {
  return {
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
    ...overrides,
  };
}

function makePoolWindow(
  accounts: readonly LimitAccount[],
  overrides: Partial<LimitPoolWindow> = {},
): LimitPoolWindow {
  const win = {
    id: "weekly",
    kind: "weekly" as const,
    label: "Weekly",
    usedPercent: 20,
    windowDurationMins: 7 * 24 * 60,
  };
  const members = accounts.map((account) => ({ account, window: win, refillPercent: 20 }));
  return {
    id: "weekly",
    kind: "weekly",
    label: "Weekly",
    members,
    columns: members,
    remainingPercent: 80,
    usedPercent: 20,
    pace: "on",
    runsOutInMs: null,
    resets: [],
    ...overrides,
  };
}

describe("windowHistory range options", () => {
  it("uses 24h default with 24h|7d options for session/5h windows", () => {
    const acct = makeAccount({});
    const sessionWin = makePoolWindow([acct], {
      id: "five_hour",
      kind: "session",
      label: "Session",
      members: [
        {
          account: acct,
          window: { id: "five_hour", kind: "session", label: "Session", usedPercent: 10, windowDurationMins: 300 },
          refillPercent: 10,
        },
      ],
    });
    expect(defaultWindowHistoryDays(sessionWin)).toBe(1);
    expect(windowHistoryRangeOptions(sessionWin).map((o) => o.label)).toEqual(["24h", "7d"]);
  });

  it("uses 7d default with 7d|30d options for weekly windows", () => {
    const acct = makeAccount({});
    const weeklyWin = makePoolWindow([acct]);
    expect(defaultWindowHistoryDays(weeklyWin)).toBe(7);
    expect(windowHistoryRangeOptions(weeklyWin).map((o) => o.label)).toEqual(["7d", "30d"]);
  });
});

describe("matchWindowHistory", () => {
  it("backfills empty buckets of a single live Codex account from codex-passive", () => {
    const account = makeAccount({});
    const pool: LimitPool = { driver: "codex", label: "Codex", accounts: [account], windows: [] };
    const window = makePoolWindow([account]);

    const live = makeSeries({
      accountKey: "me@example.com",
      bars: [makeBar(0, null), makeBar(1, null), makeBar(2, 76)],
      currentRemainingPct: 76,
    });
    const passive = makeSeries({
      accountKey: "codex-passive",
      accountLabel: "Local history",
      bars: [makeBar(0, 95), makeBar(1, 88), makeBar(2, 70)],
      mostRecentResetAtMs: Date.parse("2026-12-18T00:00:00Z"),
      mostRecentResetReason: "scheduled",
      mostRecentResetObserved: true,
    });

    const matched = matchWindowHistory(pool, window, [passive, live]);
    expect(matched).toHaveLength(1);
    expect(matched[0]!.series?.bars.map((b) => b.remainingPct)).toEqual([95, 88, 76]);
    expect(matched[0]!.series?.mostRecentResetObserved).toBe(true);
  });

  it("does not mix codex-passive into multi-account Codex cards", () => {
    const acct1 = makeAccount({ key: "codex:a@example.com", email: "a@example.com", displayName: "Codex (a@example.com)" });
    const acct2 = makeAccount({ key: "codex:b@example.com", email: "b@example.com", displayName: "Codex (b@example.com)" });
    const pool: LimitPool = { driver: "codex", label: "Codex", accounts: [acct1, acct2], windows: [] };
    const window = makePoolWindow([acct1, acct2]);

    const seriesA = makeSeries({ accountKey: "a@example.com", bars: [makeBar(0, null), makeBar(1, 60)] });
    const passive = makeSeries({ accountKey: "codex-passive", bars: [makeBar(0, 95), makeBar(1, 85)] });

    const matched = matchWindowHistory(pool, window, [passive, seriesA]);
    expect(matched[0]!.series?.bars.map((b) => b.remainingPct)).toEqual([null, 60]);
    expect(matched[1]!.series).toBeNull();
  });

  it("matches Antigravity accounts by email and ignores orphan un-emailed rows", () => {
    const acct1 = makeAccount({
      key: "antigravity:a@example.com",
      driver: "antigravity",
      providerLabel: "Antigravity",
      displayName: "Antigravity (a@example.com)",
      email: "a@example.com",
    });
    const acct2 = makeAccount({
      key: "antigravity:b@example.com",
      driver: "antigravity",
      providerLabel: "Antigravity",
      displayName: "Antigravity (b@example.com)",
      email: "b@example.com",
    });
    const pool: LimitPool = { driver: "antigravity", label: "Antigravity", accounts: [acct1, acct2], windows: [] };
    const window = makePoolWindow([acct1, acct2], { id: "gemini-weekly", label: "Gemini · Weekly" });

    const orphan = makeSeries({ provider: "antigravity", accountKey: "antigravity", windowId: "gemini-weekly" });
    const s1 = makeSeries({ provider: "antigravity", accountKey: "a@example.com", windowId: "gemini-weekly", currentRemainingPct: 90 });
    const s2 = makeSeries({ provider: "antigravity", accountKey: "b@example.com", windowId: "gemini-weekly", currentRemainingPct: 40 });

    const matched = matchWindowHistory(pool, window, [orphan, s1, s2]);
    expect(matched.map((m) => m.series?.accountKey)).toEqual(["a@example.com", "b@example.com"]);
    expect(matched.map((m) => m.profileNumber)).toEqual([1, 2]);
  });

  it("matches Claude seven_day window against weekly or seven_day series", () => {
    const acct = makeAccount({
      key: "claude:dev@example.com",
      driver: "claude",
      providerLabel: "Claude Code",
      displayName: "Claude (dev@example.com)",
      email: "dev@example.com",
    });
    const pool: LimitPool = { driver: "claude", label: "Claude Code", accounts: [acct], windows: [] };
    const window = makePoolWindow([acct], { id: "seven_day", label: "Weekly" });
    const series = makeSeries({ provider: "claude", accountKey: "dev@example.com", windowId: "seven_day" });

    const matched = matchWindowHistory(pool, window, [series]);
    expect(matched[0]!.series?.windowId).toBe("seven_day");
  });

  it("deduplicates overlapping reset events when merging passive backfill", () => {
    const resetAt = Date.parse("2026-12-18T00:00:00Z");
    const resetEvent = {
      provider: "codex" as const,
      accountKey: "me@example.com",
      windowId: "weekly",
      detectedAtMs: resetAt,
      previousResetsAtMs: null,
      newResetsAtMs: null,
      beforeRemainingPct: 20,
      afterRemainingPct: 100,
      reason: "scheduled" as const,
    };
    const merged = mergePassiveCodexBackfill(
      makeSeries({ resets: [resetEvent] }),
      makeSeries({
        accountKey: "codex-passive",
        resets: [{ ...resetEvent, accountKey: "codex-passive", detectedAtMs: resetAt + 15_000 }],
      }),
    );
    expect(merged.resets).toHaveLength(1);
  });

  it("matches Codex session/weekly/monthly series by kind and duration when window IDs differ", () => {
    const account = makeAccount({});
    const pool: LimitPool = { driver: "codex", label: "Codex", accounts: [account], windows: [] };
    const sessionWindow = makePoolWindow([account], {
      id: "session",
      kind: "session",
      label: "Session",
      members: [
        {
          account,
          window: { id: "slot-a", kind: "session", label: "Session", usedPercent: 10, windowDurationMins: 300 },
          refillPercent: 10,
        },
      ],
    });
    const monthlyWindow = makePoolWindow([account], {
      id: "monthly",
      kind: "monthly",
      label: "Monthly",
      members: [
        {
          account,
          window: { id: "slot-m", kind: "monthly", label: "Monthly", usedPercent: 10, windowDurationMins: 30 * 24 * 60 },
          refillPercent: 10,
        },
      ],
    });

    const primarySeries = makeSeries({ windowId: "primary", durationSeconds: 5 * 3600 });
    const scopedSeries = makeSeries({ windowId: "codex:spark", windowLabel: "Spark · 5h" });
    const monthlySeries = makeSeries({ windowId: "custom-m", durationSeconds: 30 * 24 * 3600 });
    const weeklyByDuration = makeSeries({ windowId: "custom-w", durationSeconds: 7 * 24 * 3600 });
    const sessionByDuration = makeSeries({ windowId: "custom-s", durationSeconds: 5 * 3600 });
    const unknownByDuration = makeSeries({ windowId: "custom-u", durationSeconds: null });
    const weeklyWindow = makePoolWindow([account], {
      id: "weekly",
      kind: "weekly",
      members: [
        {
          account,
          window: { id: "slot-w", kind: "weekly", label: "Weekly", usedPercent: 10, windowDurationMins: 7 * 24 * 60 },
          refillPercent: 10,
        },
      ],
    });

    expect(matchWindowHistory(pool, sessionWindow, [scopedSeries, primarySeries])[0]!.series?.windowId).toBe(
      "primary",
    );
    expect(
      matchWindowHistory(pool, sessionWindow, [unknownByDuration, sessionByDuration])[0]!.series?.windowId,
    ).toBe("custom-s");
    expect(matchWindowHistory(pool, weeklyWindow, [weeklyByDuration])[0]!.series?.windowId).toBe(
      "custom-w",
    );
    expect(matchWindowHistory(pool, monthlyWindow, [monthlySeries])[0]!.series?.windowId).toBe(
      "custom-m",
    );
  });

  it("prefers newer or observed reset metadata and fills missing plan/timestamps when backfilling", () => {
    const older = Date.parse("2026-12-12T00:00:00Z");
    const newer = Date.parse("2026-12-19T00:00:00Z");
    const merged = mergePassiveCodexBackfill(
      makeSeries({
        planLabel: null,
        historyThroughMs: null,
        nextResetAtMs: null,
        mostRecentResetAtMs: newer,
        mostRecentResetReason: "scheduled",
        mostRecentResetObserved: false,
      }),
      makeSeries({
        accountKey: "codex-passive",
        planLabel: "Pro 100",
        historyThroughMs: older,
        nextResetAtMs: newer,
        mostRecentResetAtMs: older,
        mostRecentResetReason: "credit_redeemed",
        mostRecentResetObserved: true,
      }),
    );
    expect(merged.planLabel).toBe("Pro 100");
    expect(merged.historyThroughMs).toBe(older);
    expect(merged.nextResetAtMs).toBe(newer);
    expect(merged.mostRecentResetAtMs).toBe(older);
    expect(merged.mostRecentResetReason).toBe("credit_redeemed");
    expect(merged.mostRecentResetObserved).toBe(true);
  });
});

describe("accountLineColors", () => {
  it("produces distinct contrast-checked colors in light and dark themes", () => {
    for (const theme of [LIGHT_THEME, DARK_THEME]) {
      const colors = accountLineColors("claude", 3, theme);
      expect(colors).toHaveLength(3);
      expect(new Set(colors).size).toBe(3);
      for (const color of colors) {
        expect(contrastRatio(color, theme.colors.surface0) ?? 0).toBeGreaterThanOrEqual(3);
      }
    }
  });
});
