/** @vitest-environment jsdom */
import { findSvgIconProblem } from "@getpaseo/plugin";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ComponentProps } from "react";
import { afterEach, expect, it } from "vitest";
import type { PeriodTotals } from "./aggregate.js";
import {
  chartGeometry,
  chartSvgs,
  isSparsePointCount,
  periodIndexAt,
  PLOT_TOP,
  pointBandRange,
  SPARSE_POINT_THRESHOLD,
} from "./chart.js";
import { hides, mockLayout, moveMouse, shows } from "./screen.fixtures.js";
import { theme } from "./theme.fixtures.js";
import { UsageChart } from "./UsageChart.js";

type ChartProps = ComponentProps<typeof UsageChart>;

/** Claude costs 10, 12, 14 …, Codex 4, 5, then nothing on the third day, 7 …. */
const days = (count: number): PeriodTotals[] =>
  Array.from({ length: count }, (_, index) => {
    const figures = (costUsd: number) => ({ costUsd, totalTokens: costUsd * 1_000 });
    const claude = 10 + index * 2;
    const codex = index === 2 ? 0 : 4 + index;
    return {
      period: new Date(Date.UTC(2026, 11, 14 + index)).toISOString().slice(0, 10),
      ...figures(claude + codex),
      byProvider: { claude: figures(claude), codex: figures(codex) },
    };
  });
const WEEK = days(7);
const WEEK_TICKS = [14, 15, 16, 17, 18, 19, 20].map((day) => `DEC ${day}`);

async function showChart(width: number, props: Partial<ChartProps> = {}) {
  const measure = mockLayout(width);
  const chart = (changes: Partial<ChartProps>) => (
    <UsageChart
      theme={theme}
      periods={WEEK}
      providers={["claude", "codex"]}
      metric="cost"
      resolution="day"
      widthCacheKey={expect.getState().currentTestName!}
      {...props}
      {...changes}
    />
  );
  const { rerender } = render(chart({}));
  await measure();
  return (changes: Partial<ChartProps>) => rerender(chart(changes));
}

const plot = () => screen.getByRole("img", { name: /Usage chart/ });
const dots = (kind: "static" | "active") => screen.queryAllByTestId(`usage-chart-${kind}-dot`);
const band = () => screen.queryByTestId("usage-chart-active-band");

afterEach(cleanup);

it("dates the hours of a chart over two days", async () => {
  const periods = days(2).flatMap((day) =>
    Array.from({ length: 24 }, (_, hour) => ({
      ...day,
      period: `${day.period}T${String(hour).padStart(2, "0")}`,
    })),
  );
  await showChart(1000, { periods, resolution: "hour" });
  shows("DEC 14, 12 AM", "DEC 15, 11 PM");
  moveMouse(plot(), 999);
  shows("Dec 15, 11 PM");
});

it("draws a two-year line chart in layers Paseo accepts, with every line over every area", async () => {
  await showChart(1287, { periods: days(730) });
  const layers = screen.getAllByTestId("svg").map(({ dataset }) => dataset.svg!);
  expect(layers.map(findSvgIconProblem)).toEqual(layers.map(() => null));
  expect(layers.join("").match(/fill-opacity|stroke-linecap/g)).toEqual([
    "fill-opacity",
    "fill-opacity",
    "stroke-linecap",
    "stroke-linecap",
  ]);
});

it("keeps eight providers over 90 days in one SVG well below Paseo's limit of 64 KiB", () => {
  const periods = days(90).map(({ period }) => period);
  const series = Array.from({ length: 8 }, (_, provider) => ({
    key: `provider-${provider}`,
    color: "#10a37f",
    values: periods.map((_, day) => ((day * 7 + provider * 3) % 11) * 0.75 + 0.1),
  }));
  const svgs = chartSvgs(chartGeometry(periods, series, "cost", 800, 180), "#d0d0d0");
  expect(svgs).toHaveLength(1);
  expect(svgs[0]!.length).toBeLessThan(55_000);
  expect(findSvgIconProblem(svgs[0]!)).toBeNull();
});

it("draws every value inside the plot and a zero on its floor", () => {
  const { series } = chartGeometry(
    WEEK.map(({ period }) => period),
    (["claude", "codex"] as const).map((key) => ({
      key,
      color: "#111111",
      values: WEEK.map(({ byProvider }) => byProvider[key]!.costUsd),
    })),
    "cost",
    600,
    224,
  );
  expect(series.map(({ ys }) => ys.length)).toEqual([7, 7]);
  const ys = series.flatMap((line) => line.ys);
  expect(Math.min(...ys)).toBeGreaterThanOrEqual(PLOT_TOP);
  expect(Math.max(...ys)).toBe(224);
  expect(series[1]?.ys[2]).toBe(224);
});

it.each([
  [-1, 600, 7, null],
  [7, 600, 7, null],
  [0, 0, 7, null],
  [0, 600, 0, null],
  [0, 1, 1, { left: 0, width: 1 }],
  [0, 600, 1, { left: 0, width: 600 }],
  [0, 600, 7, { left: 0, width: 50 }],
  [3, 600, 7, { left: 250, width: 100 }],
  [6, 600, 7, { left: 550, width: 50 }],
])(
  "gives point %i of a plot %i px wide with %i points the band %o",
  (point, width, count, band) => {
    expect(pointBandRange(point, width, count)).toEqual(band);
  },
);

it("snaps the mouse to the point whose band it is in, also beside an inset", () => {
  for (let x = 0; x <= 600; x += 7) {
    const { left, width } = pointBandRange(periodIndexAt(x, 600, 7, "points")!, 600, 7)!;
    expect(x).toBeGreaterThanOrEqual(left - 1e-6);
    expect(x).toBeLessThanOrEqual(left + width + 1e-6);
  }
  // With an inset of 4 the points are at 4, 54 and 104.
  const snapped = [0, 4, 28, 30, 78, 80, 108].map((x) => periodIndexAt(x, 108, 3, "points", 4));
  expect(snapped).toEqual([0, 0, 0, 1, 1, 2, 2]);
  expect(periodIndexAt(4, 8, 3, "points", 4)).toBe(1);
});

it("marks the days of a week with dots and names each, and lights up the hovered day", async () => {
  expect([0, 1, 7, SPARSE_POINT_THRESHOLD, 24].map(isSparsePointCount)).toEqual([
    false,
    true,
    true,
    true,
    false,
  ]);
  await showChart(600);
  expect(dots("static")).toHaveLength(14);
  expect([band(), ...dots("active")]).toEqual([null]);
  shows(...WEEK_TICKS);

  moveMouse(plot(), 320);
  expect(band()?.style).toMatchObject({ left: "250px", width: "100px" });
  expect(dots("active").map(({ style }) => style.left)).toEqual(["296px", "296px"]);
  // Paseo's borders are faint, and so is the outline of the tooltip.
  const tooltip = screen.getByText("Dec 17").closest<HTMLElement>("[style*=border-top-color]");
  const outline = tooltip?.style.borderTopColor.match(/([\d.]+)\)$/)?.[1];
  expect(Number(outline)).toBeLessThanOrEqual(0.06);

  fireEvent.pointerLeave(plot());
  expect([band(), ...dots("active")]).toEqual([null]);
});

it("leaves the dots and the band out of a month, which names only three days", async () => {
  await showChart(600, { periods: days(30) });
  shows("DEC 14");
  hides("DEC 15");
  moveMouse(plot(), 300);
  expect([band(), ...dots("static")]).toEqual([null]);
  expect(dots("active")).toHaveLength(2);
});

it("names only three days of a week where there is no room for seven", async () => {
  await showChart(240);
  shows("DEC 14", "DEC 17", "DEC 20");
  hides("DEC 15");
});

it("has no dots or band in Bar mode, and none for a provider without usage in Line mode", async () => {
  const change = await showChart(600, {
    providers: ["claude", "codex", "grok"],
    chartStyle: "bar",
  });
  shows(...WEEK_TICKS);
  moveMouse(plot(), 300);
  expect([band(), ...dots("static"), ...dots("active")]).toEqual([null]);

  change({ chartStyle: "line" });
  expect(dots("static")).toHaveLength(14);
  moveMouse(plot(), 300);
  expect(dots("active")).toHaveLength(2);
});

it("keeps the tooltip as narrow as a very narrow plot", async () => {
  await showChart(100, { providers: ["claude"] });
  moveMouse(plot(), 50);
  const tooltip = screen.getByText("Claude Code").closest<HTMLElement>("[style*=max-width]");
  expect(tooltip?.style).toMatchObject({ minWidth: "100px", maxWidth: "100px" });
});
