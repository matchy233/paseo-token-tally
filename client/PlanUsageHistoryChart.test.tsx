/** @vitest-environment jsdom */
import { findSvgIconProblem } from "@getpaseo/plugin";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { QuotaWindowSeries } from "../shared/quotaHistory.js";
import { ALL_PROVIDERS } from "./aggregate.js";
import { chartGeometry, chartSvgs } from "./chart.js";
import { PlanUsageHistoryChart } from "./PlanUsageHistoryChart.js";
import { bucket, monthlyBars } from "./quotaHistory.fixtures.js";
import { providerUsageToQuotaSnapshots } from "./quotaSnapshots.js";
import { theme } from "./theme.fixtures.js";

vi.mock("@getpaseo/plugin/client/ui", () => ({
  Icon: () => null,
}));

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
      bucket("2026-12-11T12:00:00Z", 12),
      bucket("2026-12-12T00:00:00Z", 100, undefined, "scheduled"),
      { ...bucket("2026-12-19T00:00:00Z", 0), sampleCount: 2 },
    ],
    resets: [],
  },
];

const gappedBars = [null, 65, null, 60, null].map((pct, i) =>
  bucket(Date.parse("2026-12-11T00:00:00Z") + i * 12 * 3_600_000, pct),
);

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
          fetchedAt: "2026-12-19T12:00:00Z",
          windows: [{ id: "weekly", label: "Weekly", usedPct: 10 }],
        },
        // No read time: recording it would invent a history point.
        {
          providerId: "codex",
          displayName: "Codex",
          status: "available",
          fetchedAt: null,
          windows: [{ id: "weekly", label: "Weekly", usedPct: 50 }],
        },
      ],
    );
    expect(snapshots).toHaveLength(2);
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
    render(
      <PlanUsageHistoryChart
        theme={theme}
        compact={false}
        series={[{ ...sampleSeries[0]!, bars: gappedBars }]}
        visible={ALL_PROVIDERS}
        days={7}
        chartStyle="bar"
        now={now}
      />,
    );
    expect(screen.getAllByTestId("quota-estimated-bar")).toHaveLength(2);
  });

  it("does not fall back to Bar mode on frame 0 when chartStyle is line and plot width is unmeasured", () => {
    render(
      <PlanUsageHistoryChart
        theme={theme}
        compact={false}
        series={[{ ...sampleSeries[0]!, bars: gappedBars.slice(1, 4) }]}
        visible={ALL_PROVIDERS}
        days={7}
        chartStyle="line"
        now={now}
      />,
    );
    expect(screen.queryByTestId("quota-estimated-bar")).toBeNull();
  });

  it("keeps dense 90-day 8-provider UsageChart SVG well below Paseo's 64 KiB SVG limit", () => {
    const providers = [
      "codex",
      "claude",
      "grok",
      "cursor",
      "opencode",
      "antigravity",
      "pi",
      "muse",
    ] as const;
    const colors = {
      codex: "#10a37f",
      claude: "#d97757",
      grok: "#4285f4",
      cursor: "#8b5cf6",
      opencode: "#f59e0b",
      antigravity: "#ec4899",
      pi: "#06b6d4",
      muse: "#84cc16",
      copilot: "#6e7781",
      omp: "#2f9e8f",
      kilo: "#e8a33d",
    } as const;
    const periods = Array.from({ length: 90 }, (_, i) => {
      const byProvider: Record<string, { costUsd: number; totalTokens: number }> = {};
      let costUsd = 0;
      let totalTokens = 0;
      for (let p = 0; p < providers.length; p++) {
        const c = ((i * 7 + p * 3) % 11) * 0.75 + 0.1;
        const t = Math.round(c * 10_000);
        costUsd += c;
        totalTokens += t;
        byProvider[providers[p]!] = { costUsd: c, totalTokens: t };
      }
      return {
        period: new Date(now - (90 - i) * 86_400_000).toISOString().slice(0, 10),
        startMs: now - (90 - i) * 86_400_000,
        costUsd,
        totalTokens,
        inputTokens: 0,
        outputTokens: 0,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        reasoningTokens: 0,
        byProvider,
      };
    });
    const series = providers.map((key) => ({
      key,
      color: colors[key],
      values: periods.map((entry) => entry.byProvider[key]!.costUsd),
    }));
    const geom = chartGeometry(
      periods.map(({ period }) => period),
      series,
      "cost",
      800,
      180,
    );
    const svgs = chartSvgs(geom, "#d0d0d0");
    expect(svgs).toHaveLength(1);
    expect(new TextEncoder().encode(svgs[0]).length).toBeLessThan(55_000);
    expect(findSvgIconProblem(svgs[0] ?? "")).toBeNull();
  });

  it("color-codes scheduled, provider/early, and credit reset lines, labels, and legend", () => {
    const { rerender } = render(
      <PlanUsageHistoryChart
        theme={theme}
        compact={false}
        series={[{ ...sampleSeries[0]!, bars: monthlyBars(false, 55) }]}
        visible={ALL_PROVIDERS}
        days={30}
        now={now}
      />,
    );
    expect(screen.getByTestId("plan-reset-line-scheduled-8")).toBeTruthy();
    expect(screen.queryByTestId("plan-reset-reason-legend")).toBeNull();

    rerender(
      <PlanUsageHistoryChart
        theme={theme}
        compact={false}
        series={[{ ...sampleSeries[0]!, bars: monthlyBars(true, 55) }]}
        visible={ALL_PROVIDERS}
        days={30}
        now={now}
      />,
    );
    expect(
      getComputedStyle(screen.getByTestId("plan-reset-line-scheduled-8")).borderLeftColor,
    ).toBe("rgb(102, 102, 102)");
    expect(
      getComputedStyle(screen.getByTestId("plan-reset-line-rebound-28")).borderLeftColor,
    ).toBe("rgb(21, 128, 61)");
    expect(
      getComputedStyle(screen.getByTestId("plan-reset-line-credit_redeemed-48")).borderLeftColor,
    ).toBe("rgb(107, 76, 230)");
    expect(screen.getByText("Reset")).toBeTruthy();
    expect(screen.getByText("Bonus")).toBeTruthy();
    expect(screen.getByText("Credit")).toBeTruthy();
    const legend = screen.getByTestId("plan-reset-reason-legend");
    expect(legend.textContent).toContain("Scheduled reset");
    expect(legend.textContent).toContain("Provider / early reset");
    expect(legend.textContent).toContain("Reset credit");
  });
});
