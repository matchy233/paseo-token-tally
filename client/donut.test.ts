import { findSvgIconProblem } from "@getpaseo/plugin";
import { describe, expect, it } from "vitest";
import type { UsageProvider } from "../shared/usage.js";
import type { ModelTotals, PeriodTotals } from "./aggregate.js";
import type { ProjectRow } from "./breakdown.js";
import { DEFAULT_DAYPARTS } from "./dayparts.js";
import {
  activeItemKeys,
  daypartDonutGeometry,
  donutSliceAt,
  donutSvg,
  mixOklab,
  modelDonutGeometry,
  projectDonutGeometry,
  resolveDonutPress,
  sliceIdForKey,
} from "./donut.js";

const PROVIDER_COLORS: Record<UsageProvider, string> = {
  codex: "#ededed",
  claude: "#d97757",
  grok: "#8f8f8f",
  cursor: "#8b8b8b",
  opencode: "#5b9bbd",
  antigravity: "#8c7bd1",
  pi: "#4d9f8a",
  muse: "#0866ff",
};

const MODEL_COLORS = {
  providerColors: PROVIDER_COLORS,
  surfaceColor: "#141414",
  mutedColor: "#8f8f8f",
} as const;

const PROJECT_COLORS = {
  accentColor: "#3b82f6",
  surfaceColor: "#141414",
  mutedColor: "#8f8f8f",
} as const;

function model(
  provider: UsageProvider,
  name: string,
  costUsd: number,
  totalTokens: number,
): ModelTotals {
  return {
    provider,
    model: name,
    costUsd,
    totalTokens,
    costShare: 0,
    tokenShare: 0,
    unpriced: costUsd === 0 && totalTokens > 0,
    unpricedTokens: costUsd === 0 ? totalTokens : 0,
  };
}

function project(key: string, costUsd: number, totalTokens: number): ProjectRow {
  return {
    key,
    name: key,
    costUsd,
    totalTokens,
    costShare: 0,
    tokenShare: 0,
    agents: 1,
    sessions: 2,
    machines: [],
  };
}

describe("mixOklab", () => {
  it("returns exact endpoints, keeps neutral mixes achromatic, and falls back on unknown inputs", () => {
    expect(mixOklab("#3b82f6", "#141414", 1)).toBe("#3b82f6");
    expect(mixOklab("#3b82f6", "#141414", 0)).toBe("#141414");
    expect(mixOklab("#fff", "rgb(0, 0, 0)", 0.5)).toMatch(/^#[0-9a-f]{6}$/);
    expect(mixOklab("var(--accent)", "#141414", 0.5)).toBe("var(--accent)");

    const gray = mixOklab("#ffffff", "#000000", 0.5);
    const [r, g, b] = [1, 3, 5].map((at) => Number.parseInt(gray.slice(at, at + 2), 16));
    expect(Math.abs(r! - g!)).toBeLessThanOrEqual(1);
    expect(Math.abs(g! - b!)).toBeLessThanOrEqual(1);
  });
});

describe("modelDonutGeometry", () => {
  it("ranks by active metric, omits zero-cost unpriced models on Cost, and includes them on Tokens", () => {
    const models = [
      model("claude", "claude-sonnet", 20, 500),
      model("claude", "claude-opus", 80, 100),
      model("codex", "gpt-5", 10, 400),
      model("pi", "custom-unpriced", 0, 250),
    ];

    const cost = modelDonutGeometry({ models, metric: "cost", ...MODEL_COLORS });
    expect(cost.total).toBe(110);
    expect(cost.slices.map((slice) => slice.label)).toEqual([
      "claude-opus",
      "claude-sonnet",
      "gpt-5",
    ]);
    expect(cost.slices[0]?.startAngle).toBe(0);
    expect(cost.slices.at(-1)?.endAngle).toBeCloseTo(Math.PI * 2, 6);

    const tokens = modelDonutGeometry({ models, metric: "tokens", ...MODEL_COLORS });
    expect(tokens.total).toBe(1250);
    expect(tokens.slices.map((slice) => slice.label)).toEqual([
      "claude-sonnet",
      "gpt-5",
      "custom-unpriced",
      "claude-opus",
    ]);
  });

  it("assigns distinct tints for up to 7 same-provider slices and collapses 8+ into Other with memberKeys", () => {
    const seven = Array.from({ length: 7 }, (_, i) =>
      model("claude", `claude-${i}`, 100 - i * 10, 100 - i * 10),
    );
    const allSeven = modelDonutGeometry({
      models: seven,
      metric: "cost",
      ...MODEL_COLORS,
      maxSlices: 6,
    });
    expect(allSeven.slices).toHaveLength(7);
    expect(allSeven.slices.every((slice) => slice.kind === "item")).toBe(true);
    expect(new Set(allSeven.slices.map((slice) => slice.color)).size).toBe(7);

    const eight = [...seven, model("claude", "claude-7", 5, 5)];
    const collapsed = modelDonutGeometry({
      models: eight,
      metric: "cost",
      ...MODEL_COLORS,
      maxSlices: 6,
    });
    expect(collapsed.slices).toHaveLength(7);
    const tail = collapsed.slices.at(-1);
    expect(tail?.kind).toBe("other");
    if (tail?.kind === "other") {
      expect(tail.count).toBe(2);
      expect(tail.value).toBe(45);
      expect(tail.label).toBe("Other (2)");
      expect(tail.memberKeys).toEqual(["claude:claude-6", "claude:claude-7"]);
    }
  });
});

describe("projectDonutGeometry", () => {
  it("starts with the theme accent and keeps at least 6 distinct swatches even for colliding or muted accents", () => {
    const seven = Array.from({ length: 7 }, (_, i) => project(`proj-${i}`, 70 - i * 5, 100));

    for (const accentColor of ["#3b82f6", "#2a9d8f", "#a88f9f"]) {
      const geometry = projectDonutGeometry({
        projects: seven,
        metric: "cost",
        ...PROJECT_COLORS,
        accentColor,
      });
      expect(geometry.slices[0]?.color).toBe(accentColor);
      expect(new Set(geometry.slices.map((slice) => slice.color)).size).toBe(7);
    }
  });

  it("returns an empty geometry when every project has zero value", () => {
    expect(
      projectDonutGeometry({
        projects: [project("idle", 0, 0)],
        metric: "cost",
        ...PROJECT_COLORS,
      }),
    ).toEqual({ total: 0, slices: [] });
  });
});

describe("donutSvg, hit testing, highlight mapping, and press resolution", () => {
  const projects = [
    project("alpha", 50, 500),
    project("beta", 25, 250),
    project("gamma", 25, 250),
  ];
  const geometry = projectDonutGeometry({ projects, metric: "cost", ...PROJECT_COLORS });

  it("produces Paseo-safe SVG for multi-slice and single-slice donuts", () => {
    const multi = donutSvg({
      slices: geometry.slices,
      size: 184,
      innerRatio: 0.66,
      separatorColor: PROJECT_COLORS.surfaceColor,
      activeId: "alpha",
    });
    expect(findSvgIconProblem(multi)).toBeNull();
    expect(multi).toContain('fill-opacity="0.35"');

    const solo = projectDonutGeometry({
      projects: [project("solo", 10, 100)],
      metric: "cost",
      ...PROJECT_COLORS,
    });
    const single = donutSvg({
      slices: solo.slices,
      size: 184,
      innerRatio: 0.66,
      separatorColor: PROJECT_COLORS.surfaceColor,
      activeId: null,
    });
    expect(findSvgIconProblem(single)).toBeNull();
    expect(single).toContain("<circle");
  });

  it("maps ring coordinates to the exact slice and rejects hole, exterior, and non-finite inputs", () => {
    const size = 180;
    const innerRatio = 0.66;
    expect(donutSliceAt({ x: 160, y: 90, size, innerRatio, slices: geometry.slices })?.id).toBe(
      "alpha",
    );
    expect(donutSliceAt({ x: 40, y: 140, size, innerRatio, slices: geometry.slices })?.id).toBe(
      "beta",
    );
    expect(donutSliceAt({ x: 40, y: 40, size, innerRatio, slices: geometry.slices })?.id).toBe(
      "gamma",
    );
    expect(donutSliceAt({ x: 90, y: 90, size, innerRatio, slices: geometry.slices })).toBeNull();
    expect(donutSliceAt({ x: 2, y: 2, size, innerRatio, slices: geometry.slices })).toBeNull();
    expect(donutSliceAt({ x: Number.NaN, y: 90, size, innerRatio, slices: geometry.slices })).toBeNull();
    expect(donutSliceAt({ x: 90, y: Number.POSITIVE_INFINITY, size, innerRatio, slices: geometry.slices })).toBeNull();
    expect(donutSliceAt({ x: 160, y: 90, size: 0, innerRatio, slices: geometry.slices })).toBeNull();
    expect(donutSliceAt({ x: 160, y: 90, size, innerRatio, slices: [] })).toBeNull();
  });

  it("maps only folded tail keys to Other and expands Other back to its memberKeys", () => {
    const eight = Array.from({ length: 8 }, (_, i) => project(`p-${i}`, 100 - i * 5, 100));
    const collapsed = projectDonutGeometry({
      projects: [...eight, project("zero-proj", 0, 500)],
      metric: "cost",
      ...PROJECT_COLORS,
      maxSlices: 6,
    });

    expect(sliceIdForKey(collapsed, null)).toBeNull();
    expect(sliceIdForKey(collapsed, "p-0")).toBe("p-0");
    expect(sliceIdForKey(collapsed, "p-7")).toBe("__other__");
    expect(sliceIdForKey(collapsed, "zero-proj")).toBeNull();

    expect([...activeItemKeys(collapsed, null)]).toEqual([]);
    expect([...activeItemKeys(collapsed, "p-0")]).toEqual(["p-0"]);
    expect([...activeItemKeys(collapsed, "__other__")]).toEqual(["p-6", "p-7"]);
  });

  it("resolves hover clicks, two-tap touch presses, misses, and Other slices", () => {
    const alpha = geometry.slices[0]!;
    expect(resolveDonutPress({ hit: null, hoveringRing: true, activeId: null })).toEqual({
      kind: "clear",
    });
    expect(resolveDonutPress({ hit: alpha, hoveringRing: true, activeId: null })).toEqual({
      kind: "open",
      itemKey: "alpha",
    });
    expect(resolveDonutPress({ hit: alpha, hoveringRing: false, activeId: null })).toEqual({
      kind: "highlight",
      id: "alpha",
    });
    expect(resolveDonutPress({ hit: alpha, hoveringRing: false, activeId: "alpha" })).toEqual({
      kind: "open",
      itemKey: "alpha",
    });

    const otherSlice = projectDonutGeometry({
      projects: Array.from({ length: 8 }, (_, i) => project(`p-${i}`, 50 - i, 10)),
      metric: "cost",
      ...PROJECT_COLORS,
      maxSlices: 6,
    }).slices.at(-1)!;
    expect(resolveDonutPress({ hit: otherSlice, hoveringRing: true, activeId: null })).toEqual({
      kind: "highlight",
      id: "__other__",
    });
  });

  it("builds chronological daypart group slices with memberKeys highlighting and non-opening presses", () => {
    const hour = (hh: string, costUsd: number, totalTokens: number): PeriodTotals => ({
      period: `2026-12-02T${hh}`,
      costUsd,
      totalTokens,
      byProvider: {},
    });
    const dayparts = daypartDonutGeometry({
      periods: [hour("08", 30, 300), hour("09", 10, 100), hour("20", 60, 600), hour("02", 0, 50)],
      boundaries: DEFAULT_DAYPARTS,
      metric: "cost",
    });
    expect(dayparts.total).toBe(100);
    expect(dayparts.slices.map((slice) => [slice.id, slice.kind, slice.sublabel])).toEqual([
      ["morning", "group", "06–12"],
      ["evening", "group", "18–00"],
    ]);
    expect(sliceIdForKey(dayparts, "2026-12-02T09")).toBe("morning");
    expect(sliceIdForKey(dayparts, "2026-12-02T02")).toBeNull();
    expect([...activeItemKeys(dayparts, "morning")]).toEqual(["2026-12-02T08", "2026-12-02T09"]);
    expect([...activeItemKeys(dayparts, "2026-12-02T09")]).toEqual(["2026-12-02T09"]);
    expect(
      resolveDonutPress({ hit: dayparts.slices[0]!, hoveringRing: true, activeId: null }),
    ).toEqual({ kind: "highlight", id: "morning" });
  });
});
