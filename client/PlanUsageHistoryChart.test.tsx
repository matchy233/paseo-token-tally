/** @vitest-environment jsdom */
import type { PluginTheme } from "@getpaseo/plugin";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { QuotaWindowSeries } from "../shared/quotaHistory.js";
import { ALL_PROVIDERS } from "./aggregate.js";
import { PlanUsageHistoryChart } from "./PlanUsageHistoryChart.js";
import { providerUsageToQuotaSnapshots } from "./quotaSnapshots.js";
import { redactedPlaceholder } from "./redaction.js";

vi.mock("@getpaseo/plugin/client/ui", () => ({
  Icon: () => null,
}));

const theme: PluginTheme = {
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

const now = Date.parse("2026-12-19T12:00:00Z");

const sampleSeries: readonly QuotaWindowSeries[] = [
  {
    provider: "codex",
    accountKey: "me@example.com",
    accountLabel: "me@example.com",
    planLabel: "Pro",
    windowId: "weekly",
    windowLabel: "Weekly",
    durationSeconds: 7 * 24 * 3600,
    currentRemainingPct: 0,
    historyThroughMs: Date.parse("2026-12-19T07:00:00Z"),
    mostRecentResetAtMs: Date.parse("2026-12-12T07:00:00Z"),
    mostRecentResetReason: "scheduled",
    mostRecentResetObserved: true,
    nextResetAtMs: Date.parse("2026-12-26T07:00:00Z"),
    bars: [
      {
        bucketStartMs: Date.parse("2026-12-11T12:00:00Z"),
        bucketEndMs: Date.parse("2026-12-12T00:00:00Z"),
        remainingPct: 12,
        minRemainingPct: 12,
        maxRemainingPct: 12,
        sampleCount: 1,
        hasReset: false,
        resetReasons: [],
      },
      {
        bucketStartMs: Date.parse("2026-12-12T00:00:00Z"),
        bucketEndMs: Date.parse("2026-12-12T12:00:00Z"),
        remainingPct: 100,
        minRemainingPct: 100,
        maxRemainingPct: 100,
        sampleCount: 1,
        hasReset: true,
        resetReasons: ["scheduled"],
      },
      {
        bucketStartMs: Date.parse("2026-12-19T00:00:00Z"),
        bucketEndMs: Date.parse("2026-12-19T12:00:00Z"),
        remainingPct: 0,
        minRemainingPct: 0,
        maxRemainingPct: 0,
        sampleCount: 2,
        hasReset: false,
        resetReasons: [],
      },
    ],
    resets: [],
  },
  {
    provider: "antigravity",
    accountKey: "me@example.com",
    accountLabel: "me@example.com",
    planLabel: "Pro",
    windowId: "gemini-pro",
    windowLabel: "Gemini Pro · 5-hour",
    durationSeconds: 5 * 3600,
    currentRemainingPct: 74,
    historyThroughMs: Date.parse("2026-12-19T11:30:00Z"),
    mostRecentResetAtMs: Date.parse("2026-12-19T08:00:00Z"),
    mostRecentResetReason: "scheduled",
    mostRecentResetObserved: true,
    nextResetAtMs: Date.parse("2026-12-19T13:00:00Z"),
    bars: [
      {
        bucketStartMs: Date.parse("2026-12-19T00:00:00Z"),
        bucketEndMs: Date.parse("2026-12-19T12:00:00Z"),
        remainingPct: 74,
        minRemainingPct: 74,
        maxRemainingPct: 100,
        sampleCount: 3,
        hasReset: true,
        resetReasons: ["scheduled"],
      },
    ],
    resets: [],
  },
];

afterEach(cleanup);

describe("PlanUsageHistoryChart", () => {
  it("renders Recent plan usage headline, Reset marker, and switches series and window range", () => {
    const onDaysChange = vi.fn();
    render(
      <PlanUsageHistoryChart
        theme={theme}
        compact={false}
        series={sampleSeries}
        visible={ALL_PROVIDERS}
        days={30}
        onDaysChange={onDaysChange}
        now={now}
      />,
    );

    expect(screen.getByText("Recent plan usage")).toBeTruthy();
    expect(screen.getAllByText("0%").length).toBeGreaterThanOrEqual(2);
    expect(screen.getByText("Most recent reset")).toBeTruthy();
    expect(screen.getByText("Next reset")).toBeTruthy();
    expect(screen.getByText("Reset")).toBeTruthy();

    fireEvent.click(screen.getByText("7d"));
    expect(onDaysChange).toHaveBeenCalledWith(7);

    fireEvent.click(screen.getByText("Antigravity · Gemini Pro · 5-hour"));
    expect(screen.getByText("74%")).toBeTruthy();
  });

  it("converts Paseo ProviderUsage reports (including Antigravity) into QuotaSnapshotInput", () => {
    const snapshots = providerUsageToQuotaSnapshots(
      [
        {
          providerId: "antigravity",
          displayName: "Antigravity (me@example.com)",
          status: "available",
          planLabel: "Pro",
          sourceLabel: null,
          error: null,
          fetchedAt: "2026-12-19T11:30:00Z",
          windows: [
            {
              id: "gemini-pro",
              label: "Gemini Pro · 5-hour",
              usedPct: 26,
              remainingPct: 74,
              resetsAt: "2026-12-19T13:00:00Z",
              durationSeconds: 18_000,
            },
          ],
        },
      ],
      now,
    );
    expect(snapshots).toEqual([
      expect.objectContaining({
        provider: "antigravity",
        accountKey: "me@example.com",
        windowId: "gemini-pro",
        usedPct: 26,
        remainingPct: 74,
        source: "paseo",
      }),
    ]);

    // Empty displayName must never yield an empty accountKey (which violates Zod min(1)).
    const emptyNameSnapshots = providerUsageToQuotaSnapshots(
      [
        {
          providerId: "claude",
          displayName: "   ",
          status: "available",
          windows: [{ id: "weekly", label: "Weekly", usedPct: 10 }],
        },
      ],
      now,
    );
    expect(emptyNameSnapshots[0]?.accountKey).toBe("claude");
  });

  it("disambiguates multiple accounts for the same provider window, masks emails by default, and shows no-data on empty bars", () => {
    const multiAccountSeries: QuotaWindowSeries[] = [
      {
        ...sampleSeries[0]!,
        accountKey: "codex-passive",
        accountLabel: "Local history",
        bars: [
          ...sampleSeries[0]!.bars,
          {
            bucketStartMs: now - 5 * 86_400_000,
            bucketEndMs: now - 4 * 86_400_000,
            remainingPct: null,
            minRemainingPct: null,
            maxRemainingPct: null,
            sampleCount: 0,
            hasReset: false,
            resetReasons: [],
          },
        ],
      },
      {
        ...sampleSeries[0]!,
        accountKey: "work@example.com",
        accountLabel: "work@example.com",
        currentRemainingPct: 82,
      },
    ];
    render(
      <PlanUsageHistoryChart
        theme={theme}
        compact={false}
        series={multiAccountSeries}
        visible={ALL_PROVIDERS}
        days={30}
        onDaysChange={() => {}}
        now={now}
      />,
    );

    expect(screen.getByText("Codex · Weekly · Local history")).toBeTruthy();
    // Email accounts appear as readable Profile N pills and never leak plaintext email by default.
    expect(screen.queryByText(/work@example\.com/)).toBeNull();
    const profilePill = screen.getByText("Codex · Weekly · Profile 1");
    fireEvent.click(profilePill);
    // Still masked in the headline until clicked directly.
    expect(screen.getByText("82%")).toBeTruthy();
    expect(screen.queryByText(/work@example\.com/)).toBeNull();
    // Clicking the redacted headline text reveals the email.
    const maskedEmail = redactedPlaceholder("work@example.com");
    fireEvent.click(screen.getByText(maskedEmail));
    expect(screen.getByText("work@example.com")).toBeTruthy();

    // Switch back to Local history and click a missing bucket -> shows "—" and "No data".
    fireEvent.click(screen.getByText("Codex · Weekly · Local history"));
    const emptyBar = screen.getByLabelText(/no data/i);
    fireEvent.click(emptyBar);
    expect(screen.getByText("—")).toBeTruthy();
    expect(screen.getByText(/No data/)).toBeTruthy();
  });

  it("aligns Profile numbering with accountProfiles and styles selected pill with theme accent", () => {
    const claudeSeries: QuotaWindowSeries[] = [
      {
        ...sampleSeries[0]!,
        provider: "claude",
        accountKey: "second@example.com",
        accountLabel: "second@example.com",
        windowId: "weekly",
        windowLabel: "Weekly",
      },
      {
        ...sampleSeries[0]!,
        provider: "claude",
        accountKey: "first@example.com",
        accountLabel: "first@example.com",
        windowId: "weekly",
        windowLabel: "Weekly",
      },
      {
        ...sampleSeries[0]!,
        provider: "claude",
        accountKey: "fable",
        accountLabel: "Fable",
        windowId: "weekly",
        windowLabel: "Weekly",
      },
    ];
    const accountProfiles = new Map<string, number>([
      ["claude\0first@example.com", 1],
      ["claude\0second@example.com", 2],
    ]);

    render(
      <PlanUsageHistoryChart
        theme={theme}
        compact={false}
        series={claudeSeries}
        visible={ALL_PROVIDERS}
        days={30}
        onDaysChange={() => {}}
        now={now}
        accountProfiles={accountProfiles}
      />,
    );

    const fablePill = screen.getByRole("button", { name: "Claude Code · Weekly · Fable" });
    const profile1Pill = screen.getByRole("button", { name: "Claude Code · Weekly · Profile 1" });
    const profile2Pill = screen.getByRole("button", { name: "Claude Code · Weekly · Profile 2" });
    // sortQuotaSeries sorts by accountKey alphabetically, so "fable" is selected initially.
    expect(getComputedStyle(fablePill).borderTopColor).toBe("rgb(107, 76, 230)");
    expect(getComputedStyle(fablePill).backgroundColor).toBe("rgba(107, 76, 230, 0.1)");
    expect(getComputedStyle(profile1Pill).borderTopColor).toBe("rgb(208, 208, 208)");

    fireEvent.click(profile1Pill);
    expect(getComputedStyle(profile1Pill).borderTopColor).toBe("rgb(107, 76, 230)");
    expect(getComputedStyle(profile1Pill).backgroundColor).toBe("rgba(107, 76, 230, 0.1)");
    expect(getComputedStyle(fablePill).borderTopColor).toBe("rgb(208, 208, 208)");

    fireEvent.click(profile2Pill);
    expect(getComputedStyle(profile2Pill).borderTopColor).toBe("rgb(107, 76, 230)");
    expect(getComputedStyle(profile1Pill).borderTopColor).toBe("rgb(208, 208, 208)");
  });
});
