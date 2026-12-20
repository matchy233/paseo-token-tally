/** @vitest-environment jsdom */
import type { PluginTheme } from "@getpaseo/plugin";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { QuotaWindowSeries } from "../shared/quotaHistory.js";
import { ALL_PROVIDERS } from "./aggregate.js";
import { PlanUsageHistoryChart } from "./PlanUsageHistoryChart.js";
import { providerUsageToQuotaSnapshots } from "./quotaSnapshots.js";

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

function selectSeries(label: string) {
  fireEvent.click(screen.getByRole("button", { name: "Quota series" }));
  fireEvent.click(screen.getByRole("menuitem", { name: label }));
}

afterEach(cleanup);

describe("PlanUsageHistoryChart", () => {
  it("renders Recent plan usage headline, Line/Bar toggle, optional window toggle, and SelectMenu series switching", () => {
    const onDaysChange = vi.fn();
    const onChartStyleChange = vi.fn();
    render(
      <PlanUsageHistoryChart
        theme={theme}
        compact={false}
        series={sampleSeries}
        visible={ALL_PROVIDERS}
        days={30}
        onDaysChange={onDaysChange}
        chartStyle="line"
        onChartStyleChange={onChartStyleChange}
        now={now}
      />,
    );

    expect(screen.getByText("Recent plan usage")).toBeTruthy();
    expect(screen.getAllByText("0%").length).toBeGreaterThanOrEqual(2);
    expect(screen.getByText("Most recent reset")).toBeTruthy();
    expect(screen.getByText("Next reset")).toBeTruthy();
    expect(screen.getByText("Reset")).toBeTruthy();

    fireEvent.click(screen.getByRole("tab", { name: "Bar" }));
    expect(onChartStyleChange).toHaveBeenCalledWith("bar");

    fireEvent.click(screen.getByRole("tab", { name: "7d" }));
    expect(onDaysChange).toHaveBeenCalledWith(7);

    selectSeries("Antigravity · Gemini Pro · 5-hour");
    expect(screen.getByText("74%")).toBeTruthy();
  });

  it("omits duplicate 7d/30d controls when onDaysChange is not provided", () => {
    render(
      <PlanUsageHistoryChart
        theme={theme}
        compact={false}
        series={sampleSeries}
        visible={ALL_PROVIDERS}
        days={30}
        now={now}
      />,
    );

    expect(screen.queryByRole("tablist", { name: "Quota history window" })).toBeNull();
    expect(screen.getByRole("tablist", { name: "Quota chart style" })).toBeTruthy();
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
    expect(emptyNameSnapshots[0]?.windowId).toBe("seven_day");
  });

  it("disambiguates multiple accounts using readable non-PII labels and aligns Profile numbers with accountProfiles", () => {
    const claudeSeries: QuotaWindowSeries[] = [
      {
        ...sampleSeries[0]!,
        provider: "claude",
        accountKey: "second@example.com",
        accountLabel: "second@example.com",
        windowId: "weekly",
        windowLabel: "Weekly",
        currentRemainingPct: 45,
      },
      {
        ...sampleSeries[0]!,
        provider: "claude",
        accountKey: "first@example.com",
        accountLabel: "first@example.com",
        windowId: "weekly",
        windowLabel: "Weekly",
        currentRemainingPct: 82,
      },
      {
        ...sampleSeries[0]!,
        provider: "claude",
        accountKey: "fable",
        accountLabel: "Fable",
        windowId: "weekly",
        windowLabel: "Weekly",
        currentRemainingPct: 60,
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
        now={now}
        accountProfiles={accountProfiles}
      />,
    );

    expect(screen.queryByText(/first@example\.com/)).toBeNull();
    expect(screen.queryByText(/second@example\.com/)).toBeNull();

    // Open menu and verify readable non-PII labels with no raw emails anywhere.
    fireEvent.click(screen.getByRole("button", { name: "Quota series" }));
    expect(screen.getByRole("menuitem", { name: "Claude Code · Fable · Weekly" })).toBeTruthy();
    expect(screen.getByRole("menuitem", { name: "Claude Code · Profile 1 · Weekly" })).toBeTruthy();
    expect(screen.getByRole("menuitem", { name: "Claude Code · Profile 2 · Weekly" })).toBeTruthy();
    expect(screen.queryByText(/example\.com/)).toBeNull();

    fireEvent.click(screen.getByRole("menuitem", { name: "Claude Code · Profile 1 · Weekly" }));
    expect(screen.getByText("82%")).toBeTruthy();
    expect(screen.queryByText(/example\.com/)).toBeNull();

    selectSeries("Claude Code · Profile 2 · Weekly");
    expect(screen.getByText("45%")).toBeTruthy();
  });

  it("shares the same framed empty, loading, and error states without mutating layout", () => {
    const { rerender } = render(
      <PlanUsageHistoryChart
        theme={theme}
        compact={false}
        series={[]}
        visible={ALL_PROVIDERS}
        days={30}
        loading
        now={now}
      />,
    );
    expect(screen.getByText("Loading plan usage history…")).toBeTruthy();
    const loadingCard = screen.getByTestId("quota-history-card");
    const loadingSelector = screen.getByTestId("quota-history-selector-row");
    const loadingPanel = screen.getByTestId("quota-history-panel");
    const loadingStyles = {
      cardMinHeight: getComputedStyle(loadingCard).minHeight,
      selectorMinHeight: getComputedStyle(loadingSelector).minHeight,
      panelMinHeight: getComputedStyle(loadingPanel).minHeight,
    };

    rerender(
      <PlanUsageHistoryChart
        theme={theme}
        compact={false}
        series={[]}
        visible={ALL_PROVIDERS}
        days={30}
        error={new Error("DB offline")}
        now={now}
      />,
    );
    expect(screen.getByText(/DB offline/)).toBeTruthy();
    expect(getComputedStyle(screen.getByTestId("quota-history-card")).minHeight).toBe(
      loadingStyles.cardMinHeight,
    );
    expect(getComputedStyle(screen.getByTestId("quota-history-selector-row")).minHeight).toBe(
      loadingStyles.selectorMinHeight,
    );
    expect(getComputedStyle(screen.getByTestId("quota-history-panel")).minHeight).toBe(
      loadingStyles.panelMinHeight,
    );

    rerender(
      <PlanUsageHistoryChart
        theme={theme}
        compact={false}
        series={[]}
        visible={ALL_PROVIDERS}
        days={30}
        now={now}
      />,
    );
    expect(screen.getByText(/Quota history records automatically as agents run/)).toBeTruthy();
    expect(getComputedStyle(screen.getByTestId("quota-history-card")).minHeight).toBe(
      loadingStyles.cardMinHeight,
    );
    expect(getComputedStyle(screen.getByTestId("quota-history-selector-row")).minHeight).toBe(
      loadingStyles.selectorMinHeight,
    );
    expect(getComputedStyle(screen.getByTestId("quota-history-panel")).minHeight).toBe(
      loadingStyles.panelMinHeight,
    );

    rerender(
      <PlanUsageHistoryChart
        theme={theme}
        compact={false}
        series={sampleSeries}
        visible={ALL_PROVIDERS}
        days={30}
        now={now}
      />,
    );
    expect(getComputedStyle(screen.getByTestId("quota-history-card")).minHeight).toBe(
      loadingStyles.cardMinHeight,
    );
    expect(getComputedStyle(screen.getByTestId("quota-history-selector-row")).minHeight).toBe(
      loadingStyles.selectorMinHeight,
    );
    expect(getComputedStyle(screen.getByTestId("quota-history-panel")).minHeight).toBe(
      loadingStyles.panelMinHeight,
    );
  });

  it("redacts PII in window labels, plan labels, error messages, and accessibility labels", () => {
    const leakySeries: QuotaWindowSeries[] = [
      {
        ...sampleSeries[0]!,
        provider: "claude",
        accountKey: "alice@secret.io",
        accountLabel: "alice@secret.io",
        planLabel: "Max (bob@company.org)",
        windowId: "seven_day",
        windowLabel: "Weekly for carol@private.dev",
      },
    ];

    const { rerender, container } = render(
      <PlanUsageHistoryChart
        theme={theme}
        compact={false}
        series={leakySeries}
        visible={ALL_PROVIDERS}
        days={30}
        now={now}
      />,
    );

    expect(container.textContent).not.toContain("alice@secret.io");
    expect(container.textContent).not.toContain("bob@company.org");
    expect(container.textContent).not.toContain("carol@private.dev");

    const chartImage = screen.getByRole("img");
    expect(chartImage.getAttribute("aria-label")).not.toContain("alice@secret.io");
    expect(chartImage.getAttribute("aria-label")).not.toContain("bob@company.org");
    expect(chartImage.getAttribute("aria-label")).not.toContain("carol@private.dev");

    rerender(
      <PlanUsageHistoryChart
        theme={theme}
        compact={false}
        series={[]}
        visible={ALL_PROVIDERS}
        days={30}
        error={new Error("Failed loading quota for dave@internal.net")}
        now={now}
      />,
    );

    const alert = screen.getByRole("alert");
    expect(alert.textContent).not.toContain("dave@internal.net");
    expect(alert.textContent).toContain("@");
  });

  it("renders dashed hatched estimated bars for quiet gaps in Bar mode while leaving leading nulls empty", () => {
    const gappedSeries: QuotaWindowSeries[] = [
      {
        ...sampleSeries[0]!,
        nextResetAtMs: Date.parse("2026-12-26T07:00:00Z"),
        bars: [
          {
            bucketStartMs: Date.parse("2026-12-11T00:00:00Z"),
            bucketEndMs: Date.parse("2026-12-11T12:00:00Z"),
            remainingPct: null,
            minRemainingPct: null,
            maxRemainingPct: null,
            sampleCount: 0,
            hasReset: false,
            resetReasons: [],
          },
          {
            bucketStartMs: Date.parse("2026-12-11T12:00:00Z"),
            bucketEndMs: Date.parse("2026-12-12T00:00:00Z"),
            remainingPct: 65,
            minRemainingPct: 65,
            maxRemainingPct: 65,
            sampleCount: 1,
            hasReset: false,
            resetReasons: [],
          },
          {
            bucketStartMs: Date.parse("2026-12-12T00:00:00Z"),
            bucketEndMs: Date.parse("2026-12-12T12:00:00Z"),
            remainingPct: null,
            minRemainingPct: null,
            maxRemainingPct: null,
            sampleCount: 0,
            hasReset: false,
            resetReasons: [],
          },
          {
            bucketStartMs: Date.parse("2026-12-12T12:00:00Z"),
            bucketEndMs: Date.parse("2026-12-13T00:00:00Z"),
            remainingPct: 60,
            minRemainingPct: 60,
            maxRemainingPct: 60,
            sampleCount: 1,
            hasReset: false,
            resetReasons: [],
          },
          {
            bucketStartMs: Date.parse("2026-12-13T00:00:00Z"),
            bucketEndMs: Date.parse("2026-12-13T12:00:00Z"),
            remainingPct: null,
            minRemainingPct: null,
            maxRemainingPct: null,
            sampleCount: 0,
            hasReset: false,
            resetReasons: [],
          },
        ],
      },
    ];

    render(
      <PlanUsageHistoryChart
        theme={theme}
        compact={false}
        series={gappedSeries}
        visible={ALL_PROVIDERS}
        days={7}
        chartStyle="bar"
        now={now}
      />,
    );

    // Leading null stays empty; both the mid-cycle gap and trailing quiet bucket render as estimated bars.
    expect(screen.getAllByTestId("quota-estimated-bar")).toHaveLength(2);
  });
});
