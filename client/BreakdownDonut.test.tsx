// @vitest-environment jsdom
import type { PluginTheme } from "@getpaseo/plugin";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { type ReactNode, useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { UsageResolution } from "../shared/usage.js";
import type { ActivitySummary } from "./activity.js";
import { ActivityBreakdownTable } from "./ActivityBreakdown.js";
import type { ModelTotals, PeriodTotals, UsageMetric, UsageOverview as Overview } from "./aggregate.js";
import type { ProjectRow } from "./breakdown.js";
import { DEFAULT_DAYPARTS } from "./dayparts.js";
import { OverlayHost } from "./Dialog.js";
import type { ProjectAgentRow } from "./figures.js";
import type { PageSize } from "./pagination.js";
import { ProjectDialog } from "./ProjectDialog.js";
import { NO_FILTER } from "./screenFilter.js";
import { ShareBar } from "./ShareBar.js";
import { UsageOverview } from "./UsageOverview.js";
import type { BreakdownView, ChartStyle } from "./usagePreferences.js";
import type { UsageRange } from "./window.js";

const platformState = vi.hoisted(() => ({ drawsSvgImages: true }));

vi.mock("./platform.js", () => ({
  get drawsSvgImages() {
    return platformState.drawsSvgImages;
  },
}));

vi.mock("@getpaseo/plugin/client/ui", () => ({
  Icon: ({ icon, name }: { icon?: { svg: string }; name?: string }) => (
    <span data-testid={icon ? "svg-icon" : `icon-${name ?? "unknown"}`} data-svg={icon?.svg} />
  ),
  Modal: Object.assign(
    ({ open, title, children }: { open?: boolean; title?: string; children?: ReactNode }) =>
      open ? (
        <div role="dialog" aria-label={title}>
          {children}
        </div>
      ) : null,
    { Content: ({ children }: { children?: ReactNode }) => children },
  ),
  ScrollView: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  TextInput: () => null,
}));

const THEME: PluginTheme = {
  colors: {
    surface0: "#141414",
    surface1: "#1c1c1c",
    surface2: "#262626",
    border: "#2e2e2e",
    foreground: "#ededed",
    foregroundMuted: "#8f8f8f",
    accent: "#3b82f6",
    accentForeground: "#ffffff",
    statusSuccess: "#22c55e",
    statusWarning: "#f59e0b",
    statusDanger: "#ef4444",
  },
};

function makeModels(count: number): ModelTotals[] {
  return Array.from({ length: count }, (_, index) => {
    const costUsd = (count - index) * 10;
    return {
      provider: index % 2 === 0 ? "claude" : "codex",
      model: `model-${index + 1}`,
      costUsd,
      totalTokens: costUsd * 1_000,
      costShare: 0.1,
      tokenShare: 0.1,
      unpriced: false,
      unpricedTokens: 0,
    };
  });
}

function makeOverview(models: readonly ModelTotals[], periods?: readonly PeriodTotals[]): Overview {
  const costUsd = models.reduce((sum, entry) => sum + entry.costUsd, 0);
  const totalTokens = models.reduce((sum, entry) => sum + entry.totalTokens, 0);
  return {
    costUsd,
    totalTokens,
    uncachedInputTokens: totalTokens * 0.4,
    cachedInputTokens: totalTokens * 0.4,
    cacheCreationTokens: totalTokens * 0.1,
    outputTokens: totalTokens * 0.1,
    reasoningTokens: 0,
    sessions: 5,
    cacheSavingsUsd: 2.5,
    cacheSavingsStatus: "available",
    categoryCost: { input: costUsd * 0.4, cacheRead: costUsd * 0.2, cacheWrite: costUsd * 0.1, output: costUsd * 0.3 },
    speedCost: { standard: costUsd, fast: 0, ultrafast: 0, premium: 0 },
    records: 10,
    unpricedRecords: 0,
    providers: [
      { provider: "claude", costUsd: costUsd * 0.6, totalTokens: totalTokens * 0.6, sessions: 3, costShare: 0.6, tokenShare: 0.6 },
      { provider: "codex", costUsd: costUsd * 0.4, totalTokens: totalTokens * 0.4, sessions: 2, costShare: 0.4, tokenShare: 0.4 },
    ],
    models,
    periods: periods ?? [
      { period: "2026-12-01", costUsd: costUsd / 2, totalTokens: totalTokens / 2, byProvider: { claude: { costUsd: costUsd / 2, totalTokens: totalTokens / 2 } } },
      { period: "2026-12-02", costUsd: costUsd / 2, totalTokens: totalTokens / 2, byProvider: { codex: { costUsd: costUsd / 2, totalTokens: totalTokens / 2 } } },
    ],
  };
}

function Harness({
  compact = false,
  metric = "cost",
  initialView = "model",
  resolution = "day",
  range = "30d",
  pageSize = 10,
  models = makeModels(3),
  figures,
}: {
  compact?: boolean;
  metric?: UsageMetric;
  initialView?: BreakdownView;
  resolution?: UsageResolution;
  range?: UsageRange;
  pageSize?: PageSize;
  models?: readonly ModelTotals[];
  figures?: Partial<Overview>;
}) {
  const [breakdown, setBreakdown] = useState<BreakdownView>(initialView);
  const [chartStyle, setChartStyle] = useState<ChartStyle>("line");
  const base = { ...makeOverview(models), ...figures };
  return (
    <UsageOverview
      theme={THEME}
      compact={compact}
      metric={metric}
      range={range}
      resolution={resolution}
      overview={base}
      comparison={undefined}
      projects={[]}
      machines={[]}
      filter={NO_FILTER}
      modelUsage={() => base}
      projectUsage={() => base}
      projectAgents={() => []}
      pageSize={pageSize}
      onPageSizeChange={() => {}}
      breakdown={breakdown}
      onBreakdownChange={setBreakdown}
      chartStyle={chartStyle}
      onChartStyleChange={setChartStyle}
      dayparts={DEFAULT_DAYPARTS}
      onDaypartsChange={() => {}}
      notices={[]}
    />
  );
}

afterEach(() => {
  platformState.drawsSvgImages = true;
  cleanup();
});

describe("UsageOverview, ShareBar, ActivityBreakdown, and ProjectDialog", () => {
  it("renders donut, model dialog via Space key, speed cost, unavailable/partial cache savings, and Thinking split", () => {
    const { unmount } = render(
      <Harness
        figures={{
          costUsd: 50,
          categoryCost: { input: 10, cacheRead: 10, cacheWrite: 10, output: 10 },
          speedCost: { standard: 40, fast: 8, ultrafast: 2, premium: 5 },
          cacheSavingsUsd: 0,
          cacheSavingsStatus: "unavailable",
        }}
      />,
    );
    expect(screen.getByText("Cache savings").nextElementSibling?.textContent).toBe("Unavailable");
    expect(screen.getByText("Cost by speed")).toBeTruthy();
    expect(screen.getByText("$5.00").parentElement?.textContent).toBe("Premium $5.00");

    const legend = screen.getByRole("list", { name: "Model share breakdown" });
    const item = within(legend).getByRole("listitem", { name: /model-1/ });
    item.focus();
    fireEvent.keyDown(item, { key: " " });
    const dialog = screen.getByRole("dialog", { name: "model-1" });
    expect(within(dialog).getByLabelText("Other $10.00, 20.0%")).toBeTruthy();
    unmount();

    render(
      <Harness
        metric="tokens"
        figures={{
          outputTokens: 1_000,
          reasoningTokens: 400,
          cacheSavingsUsd: 1.5,
          cacheSavingsStatus: "partial",
        }}
      />,
    );
    expect(screen.getByText("Cache savings").nextElementSibling?.textContent).toBe("$1.50 (partial)");
    expect(screen.queryByText("Cost by speed")).toBeNull();
    expect(screen.getByLabelText(/^Thinking 400,/)).toBeTruthy();
    expect(screen.getByLabelText(/^Other output 600,/)).toBeTruthy();
  });

  it("fills the full ShareBar track when segment totals are under $1", () => {
    const { container } = render(
      <ShareBar
        theme={THEME}
        title="Cost by type"
        segments={[
          { label: "Input", value: 0.15, ink: 0.6 },
          { label: "Output", value: 0.1, ink: 1 },
          { label: "Cache read", value: 0, ink: 0.3 },
        ]}
        format={(value) => value.toFixed(2)}
      />,
    );
    const bar = container.querySelector('[aria-hidden="true"]')!;
    const growth = Array.from(bar.children, (el) => Number(getComputedStyle(el as HTMLElement).flexGrow));
    expect(growth).toHaveLength(2);
    expect(growth[0]).toBeCloseTo(60);
    expect(growth[1]).toBeCloseTo(40);
  });

  it("renders ActivityBreakdown rows and switches category and sort controls", () => {
    const activity: ActivitySummary = {
      available: true,
      totalCalls: 18,
      totalErrors: 3,
      totalEstInputTokens: 1_400,
      totalEstOutputTokens: 14_600,
      totalEstTokens: 16_000,
      byKind: {
        tool: { kind: "tool", calls: 15, errors: 2, share: 15 / 18, estInputTokens: 1_000, estOutputTokens: 3_000, estTokens: 4_000, tokenShare: 0.25 },
        skill: { kind: "skill", calls: 0, errors: 0, share: 0, estInputTokens: 0, estOutputTokens: 0, estTokens: 0, tokenShare: 0 },
        mcp: { kind: "mcp", calls: 3, errors: 1, share: 3 / 18, estInputTokens: 400, estOutputTokens: 11_600, estTokens: 12_000, tokenShare: 0.75 },
        subagent: { kind: "subagent", calls: 0, errors: 0, share: 0, estInputTokens: 0, estOutputTokens: 0, estTokens: 0, tokenShare: 0 },
      },
      rows: [
        {
          key: "tool::Bash",
          kind: "tool",
          namespace: null,
          name: "Bash",
          displayName: "Bash",
          calls: 15,
          errors: 2,
          errorRate: 2 / 15,
          share: 15 / 18,
          estInputTokens: 1_000,
          estOutputTokens: 3_000,
          estTokens: 4_000,
          tokenShare: 0.25,
          avgDurationMs: 1_200,
          providers: ["claude"],
          machines: ["host-a"],
        },
        {
          key: "mcp:paseo:list_agents",
          kind: "mcp",
          namespace: "paseo",
          name: "list_agents",
          displayName: "paseo / list_agents",
          calls: 3,
          errors: 1,
          errorRate: 1 / 3,
          share: 3 / 18,
          estInputTokens: 400,
          estOutputTokens: 11_600,
          estTokens: 12_000,
          tokenShare: 0.75,
          avgDurationMs: null,
          providers: ["codex"],
          machines: ["host-a"],
        },
      ],
    };

    const onSort = vi.fn();
    render(
      <ActivityBreakdownTable
        theme={THEME}
        compact={false}
        summary={activity}
        kindFilter="all"
        onKindFilterChange={() => {}}
        sortBy="calls"
        onSortByChange={onSort}
      />,
    );
    expect(screen.getByText("Bash")).toBeTruthy();
    expect(screen.getByText("paseo / list_agents")).toBeTruthy();
    fireEvent.click(screen.getByRole("tab", { name: "~Tokens" }));
    expect(onSort).toHaveBeenCalledWith("tokens");
  });

  it("calls onOpenAgent with raw agentId from ProjectDialog and omits button affordance when absent", () => {
    const project: ProjectRow = {
      key: "proj-1",
      name: "paseo-token-tally",
      costUsd: 12,
      totalTokens: 100_000,
      costShare: 1,
      tokenShare: 1,
      sessions: 3,
      agents: 1,
      machines: [],
    };
    const agents: readonly ProjectAgentRow[] = [
      {
        key: "host-a:agent-1",
        agentId: "agent-1",
        serverId: "host-a",
        provider: "claude",
        title: "Refactor limits view",
        archived: false,
        costUsd: 12,
        totalTokens: 100_000,
      },
    ];
    const onOpenAgent = vi.fn();
    const { unmount } = render(
      <OverlayHost>
        <ProjectDialog
          theme={THEME}
          compact={false}
          project={project}
          usage={makeOverview(makeModels(1))}
          agents={agents}
          metric="cost"
          resolution="day"
          multiHost={false}
          onOpenAgent={onOpenAgent}
          onClose={() => {}}
        />
      </OverlayHost>,
    );
    fireEvent.click(screen.getByRole("button", { name: /Refactor limits view/ }));
    expect(onOpenAgent).toHaveBeenCalledWith("agent-1");
    unmount();

    render(
      <OverlayHost>
        <ProjectDialog
          theme={THEME}
          compact={false}
          project={project}
          usage={makeOverview(makeModels(1))}
          agents={agents}
          metric="cost"
          resolution="day"
          multiHost={false}
          onClose={() => {}}
        />
      </OverlayHost>,
    );
    expect(screen.queryByRole("button", { name: /Refactor limits view/ })).toBeNull();
  });
});
