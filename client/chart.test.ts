import { describe, expect, it } from "vitest";
import type { PeriodTotals } from "./aggregate.js";
import { findSvgIconProblem } from "@getpaseo/plugin";
import {
  chartGeometry,
  chartSvg,
  niceScale,
  periodIndexAt,
  stackedColumns,
  tooltipPlacement,
} from "./chart.js";

describe("niceScale", () => {
  it("rounds the peak up to a round step", () => {
    expect(niceScale(250, 4)).toEqual({ max: 300, ticks: [0, 100, 200, 300] });
    expect(niceScale(65, 4)).toEqual({ max: 80, ticks: [0, 20, 40, 60, 80] });
  });

  it("steps by 1, 2, 5 or 10 times a power of ten", () => {
    expect(niceScale(4, 4)).toEqual({ max: 4, ticks: [0, 1, 2, 3, 4] });
    expect(niceScale(7, 4)).toEqual({ max: 8, ticks: [0, 2, 4, 6, 8] });
    expect(niceScale(900, 4).max).toBe(1000);
    expect(niceScale(0.3, 4).ticks).toHaveLength(4);
  });

  it("collapses to one tick without data", () => {
    expect(niceScale(0, 4)).toEqual({ max: 0, ticks: [0] });
  });
});

const periods: PeriodTotals[] = [
  {
    period: "a",
    costUsd: 10,
    totalTokens: 100,
    byProvider: { claude: { costUsd: 10, totalTokens: 100 } },
  },
  {
    period: "b",
    costUsd: 250,
    totalTokens: 300,
    byProvider: {
      claude: { costUsd: 200, totalTokens: 100 },
      codex: { costUsd: 50, totalTokens: 200 },
    },
  },
  { period: "c", costUsd: 0, totalTokens: 0, byProvider: {} },
];

const colors = {
  claude: "#d97757",
  codex: "#111111",
  antigravity: "#8c7bd1",
  grok: "#222222",
  cursor: "#333333",
  opencode: "#444444",
  pi: "#555555",
  muse: "#666666",
  copilot: "#777777",
  omp: "#888888",
  kilo: "#999999",
  hermes: "#aaaaaa",
  lmstudio: "#bbbbbb",
};

describe("chartGeometry", () => {
  const geometry = chartGeometry(periods, ["codex", "claude"], "cost", 400, 200, colors);

  it("scales from the largest single provider, not the stacked total", () => {
    expect(geometry.max).toBe(200);
    expect(geometry.ticks.map((tick) => tick.value)).toEqual([0, 50, 100, 150, 200]);
    expect(geometry.ticks[0]?.y).toBe(200);
    expect(geometry.ticks.at(-1)?.y).toBe(8);
  });

  it("spreads periods across the full width", () => {
    expect(geometry.xs).toEqual([0, 200, 400]);
  });

  it("draws larger series first so smaller ones stay on top", () => {
    expect(geometry.series.map((series) => series.provider)).toEqual(["claude", "codex"]);
  });

  it("builds a smooth line through every point and closes its area", () => {
    const claude = geometry.series[0];
    expect(claude?.line.startsWith("M0.00,190.40")).toBe(true);
    expect(claude?.line.match(/C/g)).toHaveLength(2);
    expect(claude?.line.endsWith("400.00,200.00")).toBe(true);
    expect(claude?.area).toBe(`${claude?.line} L400,200 L0,200 Z`);
  });

  it("switches to token values in tokens mode", () => {
    const tokens = chartGeometry(periods, ["codex", "claude"], "tokens", 400, 200, colors);
    expect(tokens.max).toBe(200);
    expect(tokens.series[0]?.provider).toBe("codex");
  });
});

describe("curve shape", () => {
  const spike = (values: number[]): PeriodTotals[] =>
    values.map((value, index) => ({
      period: String(index),
      costUsd: value,
      totalTokens: value,
      byProvider: { claude: { costUsd: value, totalTokens: value } },
    }));
  const controlYs = (line: string) =>
    [...line.matchAll(/C[\d.]+,([\d.]+) [\d.]+,([\d.]+)/g)].flatMap((match) => [
      Number(match[1]),
      Number(match[2]),
    ]);

  it("never overshoots above the peak or below zero", () => {
    const geometry = chartGeometry(
      spike([0, 1, 100, 1, 0, 0]),
      ["claude"],
      "cost",
      500,
      200,
      colors,
    );
    const ys = controlYs(geometry.series[0]?.line ?? "");
    expect(Math.min(...ys)).toBeGreaterThanOrEqual(8);
    expect(Math.max(...ys)).toBeLessThanOrEqual(200);
  });

  it("stays between neighbouring points on a steep climb", () => {
    const geometry = chartGeometry(spike([0, 1, 100, 101]), ["claude"], "cost", 300, 200, colors);
    const ys = controlYs(geometry.series[0]?.line ?? "");
    expect(Math.min(...ys)).toBeGreaterThanOrEqual(8);
    expect(Math.max(...ys)).toBeLessThanOrEqual(200);
    // The first segment (0 → 1) must not dip toward the later peak's height.
    expect(ys[0]).toBeGreaterThan(190);
  });

  it("keeps flat stretches flat", () => {
    const geometry = chartGeometry(spike([5, 5, 5]), ["claude"], "cost", 200, 100, colors);
    expect(new Set(controlYs(geometry.series[0]?.line ?? "")).size).toBe(1);
  });

  // Pinned from the ported T3 algorithm so the curve math cannot drift silently.
  it("matches the T3 curve for peaks and plateaus", () => {
    const geometry = chartGeometry(
      spike([0, 30, 10, 80, 80, 20]),
      ["claude"],
      "cost",
      500,
      108,
      colors,
    );
    expect(geometry.series[0]?.line).toBe(
      "M0.00,108.00 C33.33,95.50 66.67,70.50 100.00,70.50 C133.33,70.50 166.67,95.50 200.00,95.50 C233.33,95.50 266.67,8.00 300.00,8.00 C333.33,8.00 366.67,8.00 400.00,8.00 C433.33,8.00 466.67,58.00 500.00,83.00",
    );
  });

  it("matches the T3 curve for a steady climb", () => {
    const geometry = chartGeometry(
      spike([0, 2, 40, 100, 101]),
      ["claude"],
      "cost",
      400,
      108,
      colors,
    );
    expect(geometry.max).toBe(150);
    expect(geometry.series[0]?.line).toBe(
      "M0.00,108.00 C33.33,107.87 66.67,107.99 100.00,106.67 C133.33,105.34 166.67,92.22 200.00,81.33 C233.33,70.44 266.67,42.00 300.00,41.33 C333.33,40.67 366.67,40.69 400.00,40.67",
    );
    expect(geometry.series[0]?.total).toBe(243);
  });

  it("lies flat on the baseline without usage", () => {
    const geometry = chartGeometry(spike([0, 0, 0]), ["claude"], "cost", 200, 100, colors);
    expect(geometry.max).toBe(0);
    expect(geometry.ticks).toEqual([{ value: 0, y: 100 }]);
    expect(geometry.series[0]?.line).toBe(
      "M0.00,100.00 C33.33,100.00 66.67,100.00 100.00,100.00 C133.33,100.00 166.67,100.00 200.00,100.00",
    );
  });

  it("draws nothing for a single period", () => {
    expect(chartGeometry(spike([5]), ["claude"], "cost", 200, 100, colors).series[0]?.line).toBe(
      "",
    );
  });
});

describe("periodIndexAt", () => {
  it("snaps to the nearest point on the area chart", () => {
    expect(periodIndexAt(0, 400, 3, "points")).toBe(0);
    expect(periodIndexAt(110, 400, 3, "points")).toBe(1);
    expect(periodIndexAt(999, 400, 3, "points")).toBe(2);
  });

  it("picks the slot under the finger on the bar chart", () => {
    expect(periodIndexAt(399, 400, 4, "slots")).toBe(3);
    expect(periodIndexAt(-5, 400, 4, "slots")).toBe(0);
    expect(periodIndexAt(150, 400, 4, "slots")).toBe(1);
  });

  it("has no index without periods or width", () => {
    expect(periodIndexAt(10, 0, 4, "slots")).toBeNull();
    expect(periodIndexAt(10, 400, 0, "points")).toBeNull();
    expect(periodIndexAt(10, -1, 4, "points")).toBeNull();
  });

  it("returns the only period for a one-period chart", () => {
    expect(periodIndexAt(300, 400, 1, "points")).toBe(0);
    expect(periodIndexAt(400, 400, 1, "slots")).toBe(0);
  });
});

describe("chartSvg", () => {
  it("renders gridlines and each series in its color", () => {
    const svg = chartSvg(
      chartGeometry(periods, ["codex", "claude"], "cost", 400, 200, colors),
      "#e5e5e5",
    );
    // Paseo's Icon draws SVG in a square, so the plot sits top-left of a square canvas.
    expect(svg.startsWith('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 400"')).toBe(
      true,
    );
    expect(findSvgIconProblem(svg)).toBeNull();
    expect(svg.match(/<line /g)).toHaveLength(5);
    expect(svg).toContain('fill="#d97757" fill-opacity="0.12"');
    expect(svg).toContain('stroke="#111111" stroke-width="2"');
  });
});

describe("whole-number ticks", () => {
  const small = (amount: number): PeriodTotals[] => [
    {
      period: "a",
      costUsd: amount,
      totalTokens: amount,
      byProvider: { claude: { costUsd: amount, totalTokens: amount } },
    },
  ];
  const ticksOf = (amount: number, metric: "cost" | "tokens") => ({
    area: chartGeometry(small(amount), ["claude"], metric, 400, 200, colors).ticks.map((t) => t.value),
    stacked: stackedColumns(small(amount), ["claude"], metric).ticks,
  });

  it("keeps token ticks on whole counts for low-volume periods", () => {
    expect(ticksOf(2, "tokens")).toEqual({ area: [0, 1, 2], stacked: [0, 1, 2] });
    expect(ticksOf(2, "cost").area).toEqual([0, 0.5, 1, 1.5, 2]);
  });

  it("keeps cost ticks on whole cents so labels stay distinct", () => {
    expect(ticksOf(0.01, "cost")).toEqual({ area: [0, 0.01], stacked: [0, 0.01] });
  });
});

describe("stackedColumns", () => {
  it("stacks providers per period on a round scale of the tallest column", () => {
    const stacked = stackedColumns(periods, ["codex", "claude"], "cost");
    expect(stacked.max).toBe(300);
    expect(stacked.ticks).toEqual([0, 100, 200, 300]);
    expect(stacked.columns[1]?.height).toBeCloseTo(250 / 300);
    expect(stacked.columns[0]?.height).toBeCloseTo(10 / 300);
    expect(stacked.columns[1]?.total).toBe(250);
    expect(stacked.columns[1]?.segments).toEqual([
      { provider: "codex", share: 0.2 },
      { provider: "claude", share: 0.8 },
    ]);
    expect(stacked.columns[2]?.segments).toEqual([]);
    expect(stacked.columns[2]?.height).toBe(0);
  });

  it("leaves out providers with nothing in a period", () => {
    const stacked = stackedColumns(periods, ["codex", "claude"], "cost");
    expect(stacked.columns[0]?.segments).toEqual([{ provider: "claude", share: 1 }]);
  });

  it("stays empty without usage", () => {
    const stacked = stackedColumns([periods[2] as PeriodTotals], ["claude"], "tokens");
    expect(stacked.max).toBe(0);
    expect(stacked.columns[0]).toEqual({ period: "c", total: 0, height: 0, segments: [] });
  });
});

describe("tooltipPlacement", () => {
  const plot = { width: 600, height: 224 };
  const size = { width: 150, height: 100 };

  it("sits 12px right of and below the pointer, as T3's does", () => {
    expect(tooltipPlacement({ x: 100, y: 20 }, size, plot)).toEqual({ left: 112, top: 32 });
  });

  it("flips to the pointer's left or above it when it would run past the plot", () => {
    expect(tooltipPlacement({ x: 500, y: 150 }, size, plot)).toEqual({ left: 338, top: 38 });
    expect(tooltipPlacement({ x: 438, y: 112 }, size, plot)).toEqual({ left: 450, top: 124 });
  });

  it("stays inside a plot too small for either side", () => {
    expect(tooltipPlacement({ x: 60, y: 60 }, size, { width: 160, height: 120 })).toEqual({
      left: 0,
      top: 0,
    });
    expect(tooltipPlacement({ x: 90, y: 70 }, size, { width: 100, height: 80 })).toEqual({
      left: 0,
      top: 0,
    });
  });
});
