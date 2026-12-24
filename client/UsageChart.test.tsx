/** @vitest-environment jsdom */
import { findSvgIconProblem, type PluginTheme } from "@getpaseo/plugin";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { PeriodTotals } from "./aggregate.js";
import {
  chartGeometry,
  isSparsePointCount,
  periodIndexAt,
  PLOT_TOP,
  pointBandRange,
  SPARSE_POINT_THRESHOLD,
} from "./chart.js";
import { UsageChart } from "./UsageChart.js";

vi.mock("@getpaseo/plugin/client/ui", () => ({
  Icon: ({ icon }: { icon?: { svg: string } }) =>
    icon ? <span data-testid="plot-svg">{icon.svg}</span> : null,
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

function makeDayPeriods(days: number): PeriodTotals[] {
  const startMs = Date.UTC(2026, 11, 14);
  return Array.from({ length: days }, (_, index) => {
    const period = new Date(startMs + index * 86_400_000).toISOString().slice(0, 10);
    const claudeCost = 10 + index * 2;
    const codexCost = index === 2 ? 0 : 4 + index;
    const claudeTokens = claudeCost * 1_000;
    const codexTokens = codexCost * 1_000;
    return {
      period,
      costUsd: claudeCost + codexCost,
      totalTokens: claudeTokens + codexTokens,
      byProvider: {
        claude: { costUsd: claudeCost, totalTokens: claudeTokens },
        codex: { costUsd: codexCost, totalTokens: codexTokens },
      },
    };
  });
}

const originalResizeObserver = globalThis.ResizeObserver;
const resizeObservers: Array<{ cb: ResizeObserverCallback; targets: Set<Element> }> = [];

class MockResizeObserver implements ResizeObserver {
  private readonly entry: { cb: ResizeObserverCallback; targets: Set<Element> };
  constructor(cb: ResizeObserverCallback) {
    this.entry = { cb, targets: new Set() };
    resizeObservers.push(this.entry);
  }
  observe(target: Element) {
    this.entry.targets.add(target);
  }
  unobserve(target: Element) {
    this.entry.targets.delete(target);
  }
  disconnect() {
    this.entry.targets.clear();
  }
}

beforeAll(() => {
  globalThis.ResizeObserver = MockResizeObserver;
});

afterAll(() => {
  globalThis.ResizeObserver = originalResizeObserver;
});

function mockPlotLayout(width: number, height = 224) {
  const widthSpy = vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(width);
  const heightSpy = vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(height);
  const rectSpy = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({
    x: 0,
    y: 0,
    left: 0,
    top: 0,
    right: width,
    bottom: height,
    width,
    height,
    toJSON: () => ({}),
  });
  const flush = async () => {
    await act(async () => {
      for (const obs of resizeObservers) {
        if (obs.targets.size === 0) continue;
        obs.cb(
          [...obs.targets].map((target) => ({ target }) as ResizeObserverEntry),
          {} as ResizeObserver,
        );
      }
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  };
  const restore = () => {
    widthSpy.mockRestore();
    heightSpy.mockRestore();
    rectSpy.mockRestore();
  };
  return { flush, restore };
}

afterEach(cleanup);

it("dates the hours of a chart over two days", async () => {
  const layout = mockPlotLayout(1000);
  try {
    const hours = makeDayPeriods(2).flatMap((day) =>
      Array.from({ length: 24 }, (_, hour) => ({
        ...day,
        period: `${day.period}T${String(hour).padStart(2, "0")}`,
      })),
    );
    render(
      <UsageChart
        theme={theme}
        periods={hours}
        providers={["claude"]}
        metric="cost"
        resolution="hour"
        widthCacheKey="two-days"
      />,
    );
    await layout.flush();
    expect(screen.getByText("DEC 14, 12 AM")).toBeTruthy();
    expect(screen.getByText("DEC 15, 11 PM")).toBeTruthy();
    fireEvent.pointerMove(screen.getByRole("img", { name: /Usage chart/ }), {
      clientX: 999,
      clientY: 90,
      pointerType: "mouse",
    });
    expect(screen.getByText("Dec 15, 11 PM")).toBeTruthy();
  } finally {
    layout.restore();
  }
});

it("draws a two-year line chart in layers Paseo accepts, with every line over every area", async () => {
  const layout = mockPlotLayout(1287);
  try {
    render(
      <UsageChart
        theme={theme}
        periods={makeDayPeriods(730)}
        providers={["claude", "codex"]}
        metric="cost"
        resolution="day"
        widthCacheKey="two-years"
      />,
    );
    await layout.flush();
    const layers = screen.getAllByTestId("plot-svg").map((layer) => layer.textContent ?? "");
    expect(layers.map(findSvgIconProblem)).toEqual(layers.map(() => null));
    const shapes = layers.join("").match(/fill-opacity|stroke-linecap/g);
    expect(shapes).toEqual(["fill-opacity", "fill-opacity", "stroke-linecap", "stroke-linecap"]);
  } finally {
    layout.restore();
  }
});

describe("chart sparse-point geometry", () => {
  it("exposes per-point y coordinates on each ChartSeries matching niceScale bounds", () => {
    const periods = makeDayPeriods(7);
    const colors: Record<string, string> = {
      codex: "#111111",
      claude: "#d97757",
      grok: "#666666",
      cursor: "#8b8b8b",
      opencode: "#5b9bbd",
      antigravity: "#8c7bd1",
      pi: "#4d9f8a",
      muse: "#0866ff",
      copilot: "#6e7781",
      omp: "#2f9e8f",
      kilo: "#e8a33d",
    };
    const series = (["claude", "codex"] as const).map((key) => ({
      key,
      color: colors[key]!,
      values: periods.map((entry) => entry.byProvider[key]?.costUsd ?? 0),
    }));
    const geom = chartGeometry(
      periods.map(({ period }) => period),
      series,
      "cost",
      600,
      224,
    );

    expect(geom.series).toHaveLength(2);
    for (const series of geom.series) {
      expect(series.ys).toHaveLength(7);
      for (const y of series.ys) {
        expect(y).toBeGreaterThanOrEqual(PLOT_TOP);
        expect(y).toBeLessThanOrEqual(224);
      }
    }
    const codex = geom.series.find((s) => s.key === "codex");
    expect(codex?.ys[2]).toBe(224);
  });

  it("matches pointBandRange boundaries exactly to periodIndexAt snapping across the plot", () => {
    expect(isSparsePointCount(0)).toBe(false);
    expect(isSparsePointCount(1)).toBe(true);
    expect(isSparsePointCount(7)).toBe(true);
    expect(isSparsePointCount(SPARSE_POINT_THRESHOLD)).toBe(true);
    expect(isSparsePointCount(24)).toBe(false);

    expect(pointBandRange(-1, 600, 7)).toBeNull();
    expect(pointBandRange(7, 600, 7)).toBeNull();
    expect(pointBandRange(0, 0, 7)).toBeNull();
    expect(pointBandRange(0, 600, 0)).toBeNull();
    expect(pointBandRange(0, 1, 1)).toEqual({ left: 0, width: 1 });
    expect(pointBandRange(0, 600, 1)).toEqual({ left: 0, width: 600 });

    const width = 600;
    const count = 7;
    expect(pointBandRange(0, width, count)).toEqual({ left: 0, width: 50 });
    expect(pointBandRange(3, width, count)).toEqual({ left: 250, width: 100 });
    expect(pointBandRange(6, width, count)).toEqual({ left: 550, width: 50 });

    for (let x = 0; x <= width; x += 7) {
      const snapped = periodIndexAt(x, width, count, "points");
      expect(snapped).not.toBeNull();
      const band = pointBandRange(snapped!, width, count);
      expect(band).not.toBeNull();
      expect(x).toBeGreaterThanOrEqual(band!.left - 1e-6);
      expect(x).toBeLessThanOrEqual(band!.left + band!.width + 1e-6);
    }
  });
});

describe("UsageChart 7d sparse line interactions", () => {
  it("renders hollow static dots, all 7 day ticks on wide 7d line charts, and shows day band + active dots on hover while keeping tooltip pointer-following", async () => {
    const layout = mockPlotLayout(600);
    try {
      const periods = makeDayPeriods(7);
      render(
        <UsageChart
          theme={theme}
          periods={periods}
          providers={["claude", "codex"]}
          metric="cost"
          resolution="day"
          chartStyle="line"
          widthCacheKey="usage-chart-test-7d-wide"
        />,
      );
      await layout.flush();

      // 2 active providers x 7 days = 14 hollow static dots
      const staticDots = screen.getAllByTestId("usage-chart-static-dot");
      expect(staticDots).toHaveLength(14);
      expect(screen.queryByTestId("usage-chart-active-band")).toBeNull();
      expect(screen.queryAllByTestId("usage-chart-active-dot")).toHaveLength(0);

      // All 7 days shown on X axis at wide width
      for (const label of ["DEC 14", "DEC 15", "DEC 16", "DEC 17", "DEC 18", "DEC 19", "DEC 20"]) {
        expect(screen.getByText(label)).toBeTruthy();
      }

      // Hover near day index 3 (x = 320, snapped to x = 300)
      const plot = screen.getByRole("img", { name: /Usage chart/ });
      fireEvent.pointerMove(plot, { clientX: 320, clientY: 90, pointerType: "mouse" });

      const band = screen.getByTestId("usage-chart-active-band");
      expect(band.style.left).toBe("250px");
      expect(band.style.width).toBe("100px");

      const activeDots = screen.getAllByTestId("usage-chart-active-dot");
      expect(activeDots).toHaveLength(2);
      for (const dot of activeDots) {
        expect(dot.style.left).toBe("296px");
      }

      // Tooltip stays visible and shows the hovered day
      expect(screen.getByText("Dec 17")).toBeTruthy();

      fireEvent.pointerLeave(plot);
      expect(screen.queryByTestId("usage-chart-active-band")).toBeNull();
      expect(screen.queryAllByTestId("usage-chart-active-dot")).toHaveLength(0);
    } finally {
      layout.restore();
    }
  });

  it("omits static dots and day band on dense 30d line charts while still showing hover active dots and 3 X-axis labels", async () => {
    const layout = mockPlotLayout(600);
    try {
      const periods = makeDayPeriods(30);
      render(
        <UsageChart
          theme={theme}
          periods={periods}
          providers={["claude", "codex"]}
          metric="cost"
          resolution="day"
          chartStyle="line"
          widthCacheKey="usage-chart-test-30d-wide"
        />,
      );
      await layout.flush();

      expect(screen.queryAllByTestId("usage-chart-static-dot")).toHaveLength(0);
      // 30d keeps first / mid / last labels only (DEC 15 is day 1, not shown)
      expect(screen.getByText("DEC 14")).toBeTruthy();
      expect(screen.queryByText("DEC 15")).toBeNull();

      const plot = screen.getByRole("img", { name: /Usage chart/ });
      fireEvent.pointerMove(plot, { clientX: 300, clientY: 100, pointerType: "mouse" });

      expect(screen.queryByTestId("usage-chart-active-band")).toBeNull();
      expect(screen.getAllByTestId("usage-chart-active-dot")).toHaveLength(2);
    } finally {
      layout.restore();
    }
  });

  it("falls back to 3 X-axis labels on narrow 7d widths", async () => {
    const layout = mockPlotLayout(240);
    try {
      const periods = makeDayPeriods(7);
      render(
        <UsageChart
          theme={theme}
          periods={periods}
          providers={["claude", "codex"]}
          metric="cost"
          resolution="day"
          chartStyle="line"
          widthCacheKey="usage-chart-test-7d-narrow"
        />,
      );
      await layout.flush();

      expect(screen.getByText("DEC 14")).toBeTruthy();
      expect(screen.getByText("DEC 17")).toBeTruthy();
      expect(screen.getByText("DEC 20")).toBeTruthy();
      expect(screen.queryByText("DEC 15")).toBeNull();
    } finally {
      layout.restore();
    }
  });

  it("renders all 7 day ticks in Bar mode without line-only static dots or bands, and skips zero-total providers in Line mode", async () => {
    const layout = mockPlotLayout(600);
    try {
      const periods = makeDayPeriods(7);
      const { rerender } = render(
        <UsageChart
          theme={theme}
          periods={periods}
          providers={["claude", "codex", "grok"]}
          metric="cost"
          resolution="day"
          chartStyle="bar"
          widthCacheKey="usage-chart-test-7d-bar"
        />,
      );
      await layout.flush();

      expect(screen.queryAllByTestId("usage-chart-static-dot")).toHaveLength(0);
      for (const label of ["DEC 14", "DEC 15", "DEC 16", "DEC 17", "DEC 18", "DEC 19", "DEC 20"]) {
        expect(screen.getByText(label)).toBeTruthy();
      }
      const plot = screen.getByRole("img", { name: /Usage chart/ });
      fireEvent.pointerMove(plot, { clientX: 300, clientY: 90, pointerType: "mouse" });
      expect(screen.queryByTestId("usage-chart-active-band")).toBeNull();
      expect(screen.queryAllByTestId("usage-chart-active-dot")).toHaveLength(0);

      // In Line mode, grok has total === 0 across all 7 days so only claude + codex draw dots
      rerender(
        <UsageChart
          theme={theme}
          periods={periods}
          providers={["claude", "codex", "grok"]}
          metric="cost"
          resolution="day"
          chartStyle="line"
          widthCacheKey="usage-chart-test-7d-bar"
        />,
      );
      expect(screen.getAllByTestId("usage-chart-static-dot")).toHaveLength(14);
      fireEvent.pointerMove(plot, { clientX: 300, clientY: 90, pointerType: "mouse" });
      expect(screen.getAllByTestId("usage-chart-active-dot")).toHaveLength(2);
    } finally {
      layout.restore();
    }
  });

  it("accounts for horizontal inset in periodIndexAt and caps tooltip minWidth on ultra-narrow plots", async () => {
    // 3 points across width=108 with insetX=4 -> x positions at 4, 54, 104 (midpoints 29 and 79)
    expect(periodIndexAt(0, 108, 3, "points", 4)).toBe(0);
    expect(periodIndexAt(4, 108, 3, "points", 4)).toBe(0);
    expect(periodIndexAt(28, 108, 3, "points", 4)).toBe(0);
    expect(periodIndexAt(30, 108, 3, "points", 4)).toBe(1);
    expect(periodIndexAt(78, 108, 3, "points", 4)).toBe(1);
    expect(periodIndexAt(80, 108, 3, "points", 4)).toBe(2);
    expect(periodIndexAt(108, 108, 3, "points", 4)).toBe(2);
    // Width <= insetX * 2 falls back to full width without NaN/division by zero
    expect(periodIndexAt(4, 8, 3, "points", 4)).toBe(1);

    const layout = mockPlotLayout(100);
    try {
      const periods = makeDayPeriods(7);
      const { container } = render(
        <UsageChart
          theme={theme}
          periods={periods}
          providers={["claude"]}
          metric="cost"
          resolution="day"
          chartStyle="line"
          widthCacheKey="usage-chart-test-ultra-narrow"
        />,
      );
      await layout.flush();

      const plot = screen.getByRole("img", { name: /Usage chart/ });
      fireEvent.pointerMove(plot, { clientX: 50, clientY: 90, pointerType: "mouse" });
      const tooltipText = screen.getByText("Claude Code");
      let node: HTMLElement | null = tooltipText;
      let matchedMaxWidth: string | null = null;
      let matchedMinWidth: string | null = null;
      while (node && node !== container) {
        if (node.style.maxWidth === "100px") {
          matchedMaxWidth = node.style.maxWidth;
          matchedMinWidth = node.style.minWidth;
          break;
        }
        node = node.parentElement;
      }
      expect(matchedMaxWidth).toBe("100px");
      expect(matchedMinWidth).toBe("100px");
    } finally {
      layout.restore();
    }
  });
});
