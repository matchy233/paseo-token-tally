// @vitest-environment jsdom
import type { PluginTheme } from "@getpaseo/plugin";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { type ReactNode, useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ModelTotals, PeriodTotals, UsageMetric, UsageOverview as Overview } from "./aggregate.js";
import type { ProjectRow } from "./breakdown.js";
import { type DaypartBoundaries, DEFAULT_DAYPARTS } from "./dayparts.js";
import { UsageOverview } from "./UsageOverview.js";
import {
  type BreakdownView,
  type ChartStyle,
  readPreferences,
} from "./usagePreferences.js";
import type { UsageResolution } from "../shared/usage.js";
import type { PageSize } from "./pagination.js";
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

const UNPRICED_MODEL: ModelTotals = {
  provider: "claude",
  model: "custom-unpriced",
  costUsd: 0,
  totalTokens: 50_000,
  costShare: 0,
  tokenShare: 0.05,
  unpriced: true,
  unpricedTokens: 50_000,
};

function makeProjects(count: number, zeroCost = false): ProjectRow[] {
  return Array.from({ length: count }, (_, index) => {
    const costUsd = zeroCost ? 0 : (count - index) * 15;
    const totalTokens = (count - index) * 10_000;
    return {
      key: `proj-${index + 1}`,
      name: `project-${index + 1}`,
      costUsd,
      totalTokens,
      costShare: zeroCost ? 0 : 0.2,
      tokenShare: 0.2,
      agents: 2,
      sessions: 3,
      machines: [
        { serverId: "local", root: `/local/${index + 1}`, costUsd: costUsd / 2, totalTokens: totalTokens / 2 },
        { serverId: "remote", root: `/remote/${index + 1}`, costUsd: costUsd / 2, totalTokens: totalTokens / 2 },
      ],
    };
  });
}

function makeOverview(
  models: readonly ModelTotals[],
  periods?: readonly PeriodTotals[],
): Overview {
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
    cacheSavingsUsd: costUsd * 0.2,
    cacheSavingsStatus: "available",
    categoryCost: { input: costUsd * 0.3, cacheRead: costUsd * 0.2, cacheWrite: costUsd * 0.2, output: costUsd * 0.3 },
    speedCost: { standard: costUsd, fast: 0, ultrafast: 0, premium: 0 },
    records: models.length * 4,
    unpricedRecords: models.filter((entry) => entry.unpriced).length,
    sessions: 4,
    providers: [
      {
        provider: "claude",
        costUsd,
        totalTokens,
        costShare: costUsd > 0 ? 1 : 0,
        tokenShare: totalTokens > 0 ? 1 : 0,
        sessions: 4,
      },
    ],
    models,
    periods: periods ?? [
      {
        period: "2026-12-01",
        costUsd,
        totalTokens,
        byProvider: { claude: { costUsd, totalTokens } },
      },
    ],
  };
}

function Harness({
  compact = false,
  initialView = "model",
  metric = "cost",
  resolution = "day",
  range,
  pageSize = 20,
  models = makeModels(2),
  projects = makeProjects(2),
  periods,
  figures,
}: {
  readonly figures?: Partial<Overview>;
  readonly compact?: boolean;
  readonly initialView?: BreakdownView;
  readonly metric?: UsageMetric;
  readonly resolution?: UsageResolution;
  readonly range?: UsageRange;
  readonly pageSize?: PageSize;
  readonly models?: readonly ModelTotals[];
  readonly projects?: readonly ProjectRow[];
  readonly periods?: readonly PeriodTotals[];
}) {
  const [breakdown, setBreakdown] = useState<BreakdownView>(initialView);
  const [chartStyle, setChartStyle] = useState<ChartStyle>("line");
  const [dayparts, setDayparts] = useState<DaypartBoundaries>(DEFAULT_DAYPARTS);
  const overview = { ...makeOverview(models, periods), ...figures };
  return (
    <UsageOverview
      theme={THEME}
      compact={compact}
      overview={overview}
      projects={projects}
      machines={[
        { serverId: "local", label: "Local" },
        { serverId: "remote", label: "Remote" },
      ]}
      metric={metric}
      resolution={resolution}
      range={range ?? (resolution === "hour" ? "24h" : "7d")}
      filter={{ machines: [], providers: [], models: [], projects: [] }}
      pageSize={pageSize}
      onPageSizeChange={vi.fn()}
      breakdown={breakdown}
      onBreakdownChange={setBreakdown}
      chartStyle={chartStyle}
      onChartStyleChange={setChartStyle}
      dayparts={dayparts}
      onDaypartsChange={setDayparts}
      notices={[]}
      modelUsage={() => overview}
      projectUsage={() => overview}
    />
  );
}

function mockRingRect(ring: HTMLElement) {
  vi.spyOn(ring, "getBoundingClientRect").mockReturnValue({
    x: 0,
    y: 0,
    left: 0,
    top: 0,
    right: 184,
    bottom: 184,
    width: 184,
    height: 184,
    toJSON() {},
  });
}

afterEach(() => {
  platformState.drawsSvgImages = true;
  vi.restoreAllMocks();
  cleanup();
});

describe("Breakdown Donut layout and state persistence", () => {
  it("shows donut beside table on wide screens, uses accent project bars, and hides donut on Day", () => {
    render(<Harness compact={false} />);
    expect(screen.getByRole("img", { name: /Model share donut chart/i })).toBeTruthy();
    expect(screen.queryByRole("tablist", { name: "Breakdown display" })).toBeNull();

    fireEvent.click(screen.getByRole("tab", { name: "Project" }));
    expect(screen.getByRole("img", { name: /Project share donut chart/i })).toBeTruthy();
    const projectRow = screen.getByRole("button", { name: "project-1" });
    const barColors = Array.from(projectRow.querySelectorAll('[style*="background-color"]')).map(
      (node) => (node as HTMLElement).style.backgroundColor,
    );
    expect(barColors).toContain("rgb(59, 130, 246)");

    fireEvent.click(screen.getByRole("tab", { name: "Day" }));
    expect(screen.queryByRole("img", { name: /donut chart/i })).toBeNull();
  });

  it("preserves expanded project machine rows across compact Chart toggle and Tokens-to-Cost switches", () => {
    render(<Harness compact initialView="project" />);
    fireEvent.click(screen.getByRole("button", { name: "Show machines for project-1" }));
    expect(screen.getByRole("button", { name: "Hide machines for project-1" })).toBeTruthy();

    fireEvent.click(screen.getByRole("tab", { name: "Chart" }));
    expect(screen.getByRole("img", { name: /Project share donut chart/i })).toBeTruthy();

    fireEvent.click(screen.getByRole("tab", { name: "Table" }));
    expect(screen.getByRole("button", { name: "Hide machines for project-1" })).toBeTruthy();

    cleanup();
    const zeroCostProjects = makeProjects(2, true);
    const { rerender } = render(
      <Harness compact={false} initialView="project" metric="tokens" projects={zeroCostProjects} />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Show machines for project-1" }));
    rerender(
      <Harness compact={false} initialView="project" metric="cost" projects={zeroCostProjects} />,
    );
    expect(screen.queryByRole("list", { name: "Project share breakdown" })).toBeNull();
    expect(screen.getByRole("button", { name: "Hide machines for project-1" })).toBeTruthy();
  });

  it("renders the native stacked fallback bar when SVG images are unsupported", () => {
    platformState.drawsSvgImages = false;
    render(<Harness compact={false} />);
    expect(screen.queryByRole("img", { name: /Model share donut chart/i })).toBeNull();
    expect(screen.getByRole("list", { name: "Model share breakdown" })).toBeTruthy();
  });
});

describe("Breakdown Donut interactions and Other highlight", () => {
  it("highlights Other rows bidirectionally without highlighting zero-cost unpriced rows", () => {
    const models = [...makeModels(8), UNPRICED_MODEL];
    render(<Harness compact={false} models={models} />);
    const ring = screen.getByRole("img", { name: /Model share donut chart/i });
    const legend = screen.getByRole("list", { name: "Model share breakdown" });
    const initialCenter = ring.textContent;

    const unpricedRow = screen.getByRole("button", { name: "custom-unpriced" });
    fireEvent.pointerEnter(unpricedRow, { pointerType: "mouse" });
    expect(ring.textContent).toBe(initialCenter);
    fireEvent.pointerLeave(unpricedRow, { pointerType: "mouse" });

    const otherLegend = within(legend).getByRole("listitem", { name: /Other \(2\)/ });
    fireEvent.pointerEnter(otherLegend, { pointerType: "mouse" });
    expect(ring.textContent).toContain("Other (2)");
    expect(getComputedStyle(screen.getByRole("button", { name: "model-7" })).backgroundColor).toBe(
      "rgb(28, 28, 28)",
    );
    expect(getComputedStyle(screen.getByRole("button", { name: "model-8" })).backgroundColor).toBe(
      "rgb(28, 28, 28)",
    );
    expect(
      getComputedStyle(screen.getByRole("button", { name: "custom-unpriced" })).backgroundColor,
    ).not.toBe("rgb(28, 28, 28)");

    fireEvent.pointerLeave(otherLegend, { pointerType: "mouse" });
    expect(getComputedStyle(screen.getByRole("button", { name: "model-7" })).backgroundColor).not.toBe(
      "rgb(28, 28, 28)",
    );
  });

  it("opens the clicked slice dialog, ignores center hole clicks, and guards stale pointer measurements", async () => {
    render(<Harness compact={false} />);
    const ring = screen.getByRole("img", { name: /Model share donut chart/i });
    mockRingRect(ring);
    expect(ring.getAttribute("tabindex")).toBe("-1");

    // 3 o'clock on the 184px ring hits the first slice (model-1, 66.7%)
    fireEvent.pointerMove(ring, { pointerType: "mouse", clientX: 162, clientY: 92 });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(ring.textContent).toContain("model-1");

    // Clicking center hole clears without opening any dialog
    fireEvent.click(ring, { clientX: 92, clientY: 92 });
    expect(screen.queryByRole("dialog")).toBeNull();

    // Hover and click model-1 opens model-1 (never model-2)
    fireEvent.pointerMove(ring, { pointerType: "mouse", clientX: 162, clientY: 92 });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    fireEvent.click(ring, { clientX: 162, clientY: 92 });
    expect(screen.getByRole("dialog", { name: "model-1" })).toBeTruthy();

    // Pointer leave before async measurement resolves must not restore highlight
    fireEvent.pointerMove(ring, { pointerType: "mouse", clientX: 162, clientY: 92 });
    fireEvent.pointerLeave(ring, { pointerType: "mouse" });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(ring.textContent).toContain("Total cost");
  });

  it("requires two touch taps on a ring slice to open details and ignores touch pointerleave", () => {
    render(<Harness compact={false} />);
    const ring = screen.getByRole("img", { name: /Model share donut chart/i });
    mockRingRect(ring);

    fireEvent.pointerLeave(ring, { pointerType: "touch" });
    fireEvent.click(ring, { clientX: 162, clientY: 92, pointerType: "touch" });
    expect(ring.textContent).toContain("model-1");
    expect(screen.queryByRole("dialog")).toBeNull();

    fireEvent.pointerLeave(ring, { pointerType: "touch" });
    expect(ring.textContent).toContain("model-1");

    fireEvent.click(ring, { clientX: 162, clientY: 92, pointerType: "touch" });
    expect(screen.getByRole("dialog", { name: "model-1" })).toBeTruthy();
  });
});

describe("UsageChart Line/Bar toggle, Hour daypart donut, and Day weekday chart", () => {
  it("toggles the top UsageChart between Line and Bar modes", () => {
    render(<Harness compact={false} />);
    const toggle = screen.getByRole("tablist", { name: "Chart style" });
    const lineTab = within(toggle).getByRole("tab", { name: "Line" });
    const barTab = within(toggle).getByRole("tab", { name: "Bar" });
    expect(lineTab.getAttribute("aria-selected")).toBe("true");
    fireEvent.click(barTab);
    expect(barTab.getAttribute("aria-selected")).toBe("true");
  });

  it("renders Hour daypart horizontal bar chart with crown/lowest badges and live time-range edits", () => {
    const periods: PeriodTotals[] = [
      { period: "2026-12-02T09", costUsd: 30, totalTokens: 300, byProvider: { claude: { costUsd: 30, totalTokens: 300 } } },
      { period: "2026-12-02T23", costUsd: 70, totalTokens: 700, byProvider: { claude: { costUsd: 70, totalTokens: 700 } } },
    ];
    render(<Harness compact={false} initialView="time" resolution="hour" periods={periods} />);
    expect(screen.queryByRole("img", { name: /Time of day share donut chart/i })).toBeNull();
    expect(screen.getByText("By time of day")).toBeTruthy();
    const list = screen.getByRole("list", { name: "Time of day share breakdown" });
    const morning = within(list).getByRole("listitem", {
      name: /Morning 06–12, 30.0%, \$30.00, lowest/,
    });
    const evening = within(list).getByRole("listitem", {
      name: /Evening 18–00, 70.0%, \$70.00, highest/,
    });
    expect(within(morning).getByTestId("icon-ArrowDown")).toBeTruthy();
    expect(within(evening).getByTestId("icon-Crown")).toBeTruthy();

    // Open time-range editor and shift Night start from 00:00 -> 23:00, moving 23:00 into Night.
    fireEvent.click(screen.getByRole("button", { name: "Edit time ranges" }));
    fireEvent.click(screen.getByRole("button", { name: "Earlier Night start" }));
    const night = within(list).getByRole("listitem", {
      name: /Night 23–06, 70.0%, \$70.00, highest/,
    });
    expect(within(night).getByTestId("icon-Crown")).toBeTruthy();

    // Reset restores default boundaries.
    fireEvent.click(screen.getByRole("button", { name: "Reset time ranges" }));
    expect(
      within(list).getByRole("listitem", { name: /Evening 18–00, 70.0%, \$70.00, highest/ }),
    ).toBeTruthy();
  });

  it("renders Day weekday bar chart with peak/lowest badges and validates persisted preferences", () => {
    const periods: PeriodTotals[] = [
      { period: "2026-12-07", costUsd: 40, totalTokens: 400, byProvider: { claude: { costUsd: 40, totalTokens: 400 } } },
      { period: "2026-12-09", costUsd: 20, totalTokens: 200, byProvider: { claude: { costUsd: 20, totalTokens: 200 } } },
    ];
    render(<Harness compact={false} initialView="time" resolution="day" periods={periods} />);
    const list = screen.getByRole("list", { name: "Day of week share breakdown" });
    const monday = within(list).getByRole("listitem", { name: /Monday, 66.7%, \$40.00, highest/ });
    const wednesday = within(list).getByRole("listitem", {
      name: /Wednesday, 33.3%, \$20.00, lowest/,
    });
    expect(within(monday).getByTestId("icon-Crown")).toBeTruthy();
    expect(within(wednesday).getByTestId("icon-ArrowDown")).toBeTruthy();

    fireEvent.pointerEnter(monday, { pointerType: "mouse" });
    expect(getComputedStyle(monday).backgroundColor).toBe("rgb(28, 28, 28)");
    fireEvent.pointerLeave(monday, { pointerType: "mouse" });
    expect(getComputedStyle(monday).backgroundColor).not.toBe("rgb(28, 28, 28)");
    fireEvent.click(monday);
    expect(getComputedStyle(monday).backgroundColor).toBe("rgb(28, 28, 28)");
    fireEvent.click(monday);
    expect(getComputedStyle(monday).backgroundColor).not.toBe("rgb(28, 28, 28)");

    // Preference boundary validation falls back on invalid values without dropping valid peers.
    const parsed = readPreferences({
      chartStyle: "bar",
      dayparts: { morning: 12, afternoon: 12, evening: 18, night: 0 },
    });
    expect(parsed.chartStyle).toBe("bar");
    expect(parsed.dayparts).toEqual(DEFAULT_DAYPARTS);
  });

  it("omits pagination for 24h and 7d period tables, hides 20/50 on 30d, and keeps full options on 90d", () => {
    const hours: PeriodTotals[] = Array.from({ length: 14 }, (_, index) => ({
      period: `2026-12-02T${String(index).padStart(2, "0")}`,
      costUsd: 5,
      totalTokens: 500,
      byProvider: { claude: { costUsd: 5, totalTokens: 500 } },
    }));
    const { rerender } = render(
      <Harness compact={false} initialView="time" resolution="hour" range="24h" pageSize={5} periods={hours} />,
    );
    expect(screen.queryByRole("tablist", { name: "Rows per page" })).toBeNull();

    const days = (count: number): PeriodTotals[] =>
      Array.from({ length: count }, (_, index) => {
        const day = new Date(Date.UTC(2026, 9, 1 + index));
        const iso = day.toISOString().slice(0, 10);
        return {
          period: iso,
          costUsd: 10,
          totalTokens: 1000,
          byProvider: { claude: { costUsd: 10, totalTokens: 1000 } },
        };
      });

    rerender(
      <Harness compact={false} initialView="time" resolution="day" range="7d" pageSize={5} periods={days(7)} />,
    );
    expect(screen.queryByRole("tablist", { name: "Rows per page" })).toBeNull();

    rerender(
      <Harness compact={false} initialView="time" resolution="day" range="30d" pageSize={20} periods={days(15)} />,
    );
    const pager30 = screen.getByRole("tablist", { name: "Rows per page" });
    expect(within(pager30).getByRole("tab", { name: "5" })).toBeTruthy();
    expect(within(pager30).getByRole("tab", { name: "10" })).toBeTruthy();
    expect(within(pager30).queryByRole("tab", { name: "20" })).toBeNull();
    expect(within(pager30).queryByRole("tab", { name: "50" })).toBeNull();
    expect(within(pager30).getByRole("tab", { name: "All" }).getAttribute("aria-selected")).toBe("true");

    rerender(
      <Harness compact={false} initialView="time" resolution="day" range="90d" pageSize={20} periods={days(25)} />,
    );
    const pager90 = screen.getByRole("tablist", { name: "Rows per page" });
    expect(within(pager90).getByRole("tab", { name: "20" }).getAttribute("aria-selected")).toBe("true");
    expect(within(pager90).getByRole("tab", { name: "50" })).toBeTruthy();
  });

  it("opens model details on Space key when a legend row is focused and scales font size for million-dollar totals", () => {
    const millionModels = [{ ...makeModels(1)[0]!, costUsd: 1_318_520.27 }];
    render(<Harness compact={false} models={millionModels} />);
    const ring = screen.getByRole("img", { name: /Model share donut chart/i });
    const totalNode = within(ring).getByText("$1,318,520.27");
    expect(totalNode.style.fontSize).toBe("13px");

    const legend = screen.getByRole("list", { name: "Model share breakdown" });
    const item = within(legend).getByRole("listitem", { name: /model-1/ });
    item.focus();
    fireEvent.keyDown(item, { key: " " });
    expect(screen.getByRole("dialog", { name: "model-1" })).toBeTruthy();
  });
});

describe("Overview totals and share bars", () => {
  const cacheSavings = () => {
    const label = screen.getByText("Cache savings");
    return label.nextElementSibling?.textContent;
  };

  it("reads cache savings as Unavailable or partial when cache-read prices are missing", () => {
    const { unmount } = render(
      <Harness figures={{ cacheSavingsUsd: 0, cacheSavingsStatus: "unavailable" }} />,
    );
    expect(cacheSavings()).toBe("Unavailable");
    unmount();

    render(<Harness figures={{ cacheSavingsUsd: 1.5, cacheSavingsStatus: "partial" }} />);
    expect(cacheSavings()).toBe("$1.50 (partial)");
  });

  it("shows cost by speed with its premium beside cost by type, only for cost", () => {
    const figures = {
      speedCost: { standard: 20, fast: 8, ultrafast: 2, premium: 4 },
    } satisfies Partial<Overview>;
    const { unmount } = render(<Harness figures={figures} />);

    expect(screen.getByText("Cost by type")).toBeTruthy();
    expect(screen.getByText("Cost by speed")).toBeTruthy();
    expect(screen.getByText("$4.00").parentElement?.textContent).toBe("Premium $4.00");
    expect(screen.getByLabelText("Ultrafast $2.00, 6.7%")).toBeTruthy();
    unmount();

    render(<Harness figures={figures} metric="tokens" />);
    expect(screen.queryByText("Cost by speed")).toBeNull();
  });

  it("shows a model's cost by speed and its unsplit cost in the model dialog", () => {
    render(
      <Harness
        figures={{
          costUsd: 50,
          categoryCost: { input: 10, cacheRead: 10, cacheWrite: 10, output: 10 },
          speedCost: { standard: 40, fast: 10, ultrafast: 0, premium: 5 },
        }}
      />,
    );
    const legend = screen.getByRole("list", { name: "Model share breakdown" });
    fireEvent.keyDown(within(legend).getByRole("listitem", { name: /model-1/ }), { key: " " });

    const dialog = screen.getByRole("dialog", { name: "model-1" });
    expect(within(dialog).getByText("Cost by speed")).toBeTruthy();
    expect(within(dialog).getByText("$5.00").parentElement?.textContent).toBe("Premium $5.00");
    expect(within(dialog).getByLabelText("Other $10.00, 20.0%")).toBeTruthy();
  });

  it("leaves cost by speed out when every request ran at standard speed", () => {
    render(<Harness />);
    expect(screen.getByText("Cost by type")).toBeTruthy();
    expect(screen.queryByText("Cost by speed")).toBeNull();
  });

  it("splits output tokens into thinking and other output", () => {
    render(
      <Harness
        metric="tokens"
        figures={{ outputTokens: 1_000, reasoningTokens: 400 }}
      />,
    );
    expect(screen.getByLabelText(/^Thinking 400,/)).toBeTruthy();
    expect(screen.getByLabelText(/^Other output 600,/)).toBeTruthy();
    expect(screen.queryByLabelText(/^Output /)).toBeNull();
  });

  it("keeps output whole when the model reported no reasoning", () => {
    render(<Harness metric="tokens" figures={{ outputTokens: 1_000, reasoningTokens: 0 }} />);
    expect(screen.getByLabelText(/^Output 1K,/)).toBeTruthy();
    expect(screen.queryByLabelText(/^Thinking /)).toBeNull();
  });
});
