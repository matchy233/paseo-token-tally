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
];

afterEach(cleanup);

describe("PlanUsageHistoryChart & snapshot conversion", () => {
  it("converts Paseo ProviderUsage reports into QuotaSnapshotInput with normalized window IDs", () => {
    const snapshots = providerUsageToQuotaSnapshots(
      [
        {
          providerId: "antigravity",
          displayName: "Antigravity (me@example.com)",
          status: "available",
          planLabel: "Pro",
          fetchedAt: "2026-12-19T12:00:00Z",
          windows: [
            {
              id: "gemini-weekly",
              label: "Gemini · Weekly",
              usedPct: 26,
              resetsAt: "2026-12-26T00:00:00Z",
              durationSeconds: 7 * 24 * 3600,
            },
          ],
        },
        {
          providerId: "claude",
          displayName: "   ",
          status: "available",
          windows: [{ id: "weekly", label: "Weekly", usedPct: 10 }],
        },
      ],
      now,
    );
    expect(snapshots[0]).toMatchObject({
      provider: "antigravity",
      accountKey: "me@example.com",
      windowId: "gemini-weekly",
      remainingPct: 74,
      source: "paseo",
    });
    expect(snapshots[1]).toMatchObject({
      provider: "claude",
      accountKey: "claude",
      windowId: "seven_day",
      remainingPct: 90,
    });
  });

  it("disambiguates accounts with non-PII Profile labels and redacts emails across labels, aria-labels, and errors", () => {
    const leakySeries: QuotaWindowSeries[] = [
      {
        ...sampleSeries[0]!,
        provider: "claude",
        accountKey: "first@secret.io",
        accountLabel: "first@secret.io",
        planLabel: "Max (bob@company.org)",
        windowId: "seven_day",
        windowLabel: "Weekly for carol@private.dev",
        currentRemainingPct: 82,
      },
      {
        ...sampleSeries[0]!,
        provider: "claude",
        accountKey: "second@secret.io",
        accountLabel: "second@secret.io",
        windowId: "seven_day",
        windowLabel: "Weekly",
        currentRemainingPct: 45,
      },
    ];
    const accountProfiles = new Map<string, number>([
      ["claude\0first@secret.io", 1],
      ["claude\0second@secret.io", 2],
    ]);

    const { rerender, container } = render(
      <PlanUsageHistoryChart
        theme={theme}
        compact={false}
        series={leakySeries}
        visible={ALL_PROVIDERS}
        days={30}
        now={now}
        accountProfiles={accountProfiles}
      />,
    );

    expect(container.textContent).not.toContain("first@secret.io");
    expect(container.textContent).not.toContain("bob@company.org");
    expect(container.textContent).not.toContain("carol@private.dev");
    expect(screen.getByRole("img").getAttribute("aria-label")).not.toContain("secret.io");

    fireEvent.click(screen.getByRole("button", { name: "Quota series" }));
    expect(screen.getByRole("menuitem", { name: /Profile 1/ })).toBeTruthy();
    expect(screen.getByRole("menuitem", { name: /Profile 2/ })).toBeTruthy();
    expect(screen.queryByText(/secret\.io/)).toBeNull();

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
    expect(screen.getByRole("alert").textContent).not.toContain("dave@internal.net");
  });

  it("keeps consistent framed min-height across loading, error, empty, and loaded states", () => {
    const { rerender } = render(
      <PlanUsageHistoryChart theme={theme} compact={false} series={[]} visible={ALL_PROVIDERS} days={30} loading now={now} />,
    );
    const loadingCardH = getComputedStyle(screen.getByTestId("quota-history-card")).minHeight;
    const loadingPanelH = getComputedStyle(screen.getByTestId("quota-history-panel")).minHeight;

    for (const props of [
      { series: [] as readonly QuotaWindowSeries[], error: new Error("DB offline") },
      { series: [] as readonly QuotaWindowSeries[] },
      { series: sampleSeries },
    ]) {
      rerender(
        <PlanUsageHistoryChart theme={theme} compact={false} visible={ALL_PROVIDERS} days={30} now={now} {...props} />,
      );
      expect(getComputedStyle(screen.getByTestId("quota-history-card")).minHeight).toBe(loadingCardH);
      expect(getComputedStyle(screen.getByTestId("quota-history-panel")).minHeight).toBe(loadingPanelH);
    }
  });

  it("renders dashed hatched estimated bars for quiet gaps in Bar mode while leaving leading nulls empty", () => {
    const gappedSeries: QuotaWindowSeries[] = [
      {
        ...sampleSeries[0]!,
        bars: [
          { bucketStartMs: Date.parse("2026-12-11T00:00:00Z"), bucketEndMs: Date.parse("2026-12-11T12:00:00Z"), remainingPct: null, minRemainingPct: null, maxRemainingPct: null, sampleCount: 0, hasReset: false, resetReasons: [] },
          { bucketStartMs: Date.parse("2026-12-11T12:00:00Z"), bucketEndMs: Date.parse("2026-12-12T00:00:00Z"), remainingPct: 65, minRemainingPct: 65, maxRemainingPct: 65, sampleCount: 1, hasReset: false, resetReasons: [] },
          { bucketStartMs: Date.parse("2026-12-12T00:00:00Z"), bucketEndMs: Date.parse("2026-12-12T12:00:00Z"), remainingPct: null, minRemainingPct: null, maxRemainingPct: null, sampleCount: 0, hasReset: false, resetReasons: [] },
          { bucketStartMs: Date.parse("2026-12-12T12:00:00Z"), bucketEndMs: Date.parse("2026-12-13T00:00:00Z"), remainingPct: 60, minRemainingPct: 60, maxRemainingPct: 60, sampleCount: 1, hasReset: false, resetReasons: [] },
          { bucketStartMs: Date.parse("2026-12-13T00:00:00Z"), bucketEndMs: Date.parse("2026-12-13T12:00:00Z"), remainingPct: null, minRemainingPct: null, maxRemainingPct: null, sampleCount: 0, hasReset: false, resetReasons: [] },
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
    expect(screen.getAllByTestId("quota-estimated-bar")).toHaveLength(2);
  });
});
