import { findSvgIconProblem } from "@getpaseo/plugin";
import { describe, expect, it } from "vitest";
import type { QuotaBarPoint, QuotaResetEvent } from "../shared/contracts/quota.js";
import {
  contrastRatio,
  ensureChartContrast,
  QUOTA_PLOT_BOTTOM,
  QUOTA_PLOT_HEIGHT,
  QUOTA_PLOT_INSET_X,
  QUOTA_PLOT_TOP,
  quotaChartGeometry,
  quotaChartSvg,
  resetLabelPlacements,
  resetMarkerIndices,
} from "./quotaChart.js";

const HOUR = 3_600_000;
const BASE = Date.parse("2026-12-10T00:00:00Z");

function bar(
  index: number,
  remainingPct: number | null,
  overrides: Partial<QuotaBarPoint> = {},
): QuotaBarPoint {
  return {
    bucketStartMs: BASE + index * 12 * HOUR,
    bucketEndMs: BASE + (index + 1) * 12 * HOUR,
    remainingPct,
    minRemainingPct: remainingPct,
    maxRemainingPct: remainingPct,
    sampleCount: remainingPct === null ? 0 : 1,
    hasReset: false,
    resetReasons: [],
    ...overrides,
  };
}

function resetAt(ms: number): QuotaResetEvent {
  return {
    provider: "claude",
    accountKey: "acct-1",
    windowId: "weekly",
    detectedAtMs: ms,
    reason: "scheduled",
    beforeRemainingPct: 10,
    afterRemainingPct: 100,
    previousResetsAtMs: ms,
    newResetsAtMs: ms + 7 * 24 * HOUR,
  };
}

describe("quotaChartGeometry", () => {
  it("handles empty bars safely", () => {
    const geom = quotaChartGeometry([], [], 400);
    expect(geom.xs).toEqual([]);
    expect(geom.values).toEqual([]);
    expect(geom.runs).toEqual([]);
    expect(geom.isolatedPoints).toEqual([]);
    expect(geom.resetIndices).toEqual([]);

    const svg = quotaChartSvg(geom, "#d97757");
    expect(findSvgIconProblem(svg)).toBeNull();
    expect(svg).not.toContain("<path");
    expect(svg).not.toContain("<circle");
  });

  it("renders an isolated single-sample bucket as a dot without a line path", () => {
    const geom = quotaChartGeometry([bar(0, 72)], [], 400);
    expect(geom.runs).toEqual([]);
    expect(geom.isolatedPoints).toHaveLength(1);
    expect(geom.isolatedPoints[0]?.x).toBe(200);
    expect(geom.isolatedPoints[0]?.remainingPct).toBe(72);

    const svg = quotaChartSvg(geom, "#8c7bd1");
    expect(findSvgIconProblem(svg)).toBeNull();
    expect(svg).toContain('<circle cx="200.00"');
    expect(svg).toContain('r="2.5"');
    expect(svg).not.toContain("<path");
  });

  it("handles all-null bars with no paths or circles", () => {
    const geom = quotaChartGeometry([bar(0, null), bar(1, null), bar(2, null)], [], 300);
    expect(geom.runs).toEqual([]);
    expect(geom.isolatedPoints).toEqual([]);
    expect(geom.values).toEqual([null, null, null]);

    const svg = quotaChartSvg(geom, "#111111");
    expect(findSvgIconProblem(svg)).toBeNull();
    expect(svg).not.toContain("<path");
    expect(svg).not.toContain("<circle");
  });

  it("guards against NaN, Infinity, and out-of-range values", () => {
    const geom = quotaChartGeometry(
      [
        bar(0, Number.NaN),
        bar(1, 140),
        bar(2, -15),
        bar(3, Number.POSITIVE_INFINITY),
        bar(4, 50),
      ],
      [],
      400,
    );
    expect(geom.values).toEqual([null, 100, 0, null, 50]);
    expect(geom.runs).toHaveLength(1);
    expect(geom.runs[0]?.points.map((p) => p.remainingPct)).toEqual([100, 0]);
    expect(geom.isolatedPoints).toHaveLength(1);
    expect(geom.isolatedPoints[0]?.remainingPct).toBe(50);

    const svg = quotaChartSvg(geom, "#d97757");
    expect(findSvgIconProblem(svg)).toBeNull();
    expect(svg).not.toContain("NaN");
    expect(svg).not.toContain("Infinity");
  });

  it("breaks lines across null buckets and keeps isolated points between gaps", () => {
    const geom = quotaChartGeometry(
      [bar(0, 90), bar(1, 70), bar(2, null), bar(3, 55), bar(4, null), bar(5, 40), bar(6, 20)],
      [],
      600,
    );
    expect(geom.runs).toHaveLength(2);
    expect(geom.runs[0]?.points.map((p) => p.index)).toEqual([0, 1]);
    expect(geom.runs[1]?.points.map((p) => p.index)).toEqual([5, 6]);
    expect(geom.isolatedPoints.map((p) => p.index)).toEqual([3]);
  });

  it("extends pre-reset runs horizontally to the reset boundary with a vertical jump instead of a gap", () => {
    const geom = quotaChartGeometry(
      [bar(0, 40), bar(1, 10), bar(2, 100, { hasReset: true }), bar(3, 85)],
      [],
      300,
    );
    expect(geom.resetIndices).toEqual([2]);
    expect(geom.runs).toHaveLength(2);
    // Pre-reset run carries bucket 1's 10% level horizontally to bucket 2's x coordinate.
    expect(geom.runs[0]?.points.map((p) => [p.index, p.remainingPct])).toEqual([
      [0, 40],
      [1, 10],
      [2, 10],
    ]);
    expect(geom.runs[0]?.points[2]?.x).toBe(geom.xs[2]);
    expect(geom.runs[1]?.points.map((p) => [p.index, p.remainingPct])).toEqual([
      [2, 100],
      [3, 85],
    ]);
  });

  it("breaks lines across series.resets[].detectedAtMs even without bar.hasReset", () => {
    const bars = [bar(0, 50), bar(1, 15), bar(2, 98), bar(3, 80)];
    const eventMs = BASE + 2 * 12 * HOUR + 2 * HOUR; // inside bucket 2
    const geom = quotaChartGeometry(bars, [resetAt(eventMs)], 300);

    expect(resetMarkerIndices(bars, [resetAt(eventMs)])).toEqual([2]);
    expect(geom.runs).toHaveLength(2);
    expect(geom.runs[0]?.points.map((p) => [p.index, p.remainingPct])).toEqual([
      [0, 50],
      [1, 15],
      [2, 15],
    ]);
    expect(geom.runs[1]?.points.map((p) => [p.index, p.remainingPct])).toEqual([
      [2, 98],
      [3, 80],
    ]);

    const svg = quotaChartSvg(geom, "#d97757");
    expect(findSvgIconProblem(svg)).toBeNull();
    expect(svg).not.toContain("<defs");
    expect(svg).not.toContain("linearGradient");
    expect(svg).not.toContain(" id=");
    expect(svg.match(/stroke-width="2"/g)).toHaveLength(2);
  });

  it("produces straight L segments within plot bounds and keeps zero width finite", () => {
    const zero = quotaChartGeometry([bar(0, 50), bar(1, 25)], [], 0, QUOTA_PLOT_HEIGHT);
    expect(zero.xs).toEqual([0, 0]);
    expect(findSvgIconProblem(quotaChartSvg(zero, "#111111"))).toBeNull();

    const geom = quotaChartGeometry([bar(0, 100), bar(1, 50), bar(2, 0)], [], 400);
    expect(geom.runs[0]?.linePath).toContain(" L");
    expect(geom.runs[0]?.linePath).not.toContain(" C");
    expect(geom.runs[0]?.points[0]?.x).toBe(QUOTA_PLOT_INSET_X);
    expect(geom.runs[0]?.points[2]?.x).toBe(400 - QUOTA_PLOT_INSET_X);
    expect(geom.runs[0]?.points[0]?.y).toBe(QUOTA_PLOT_TOP);
    expect(geom.runs[0]?.points[2]?.y).toBe(QUOTA_PLOT_HEIGHT - QUOTA_PLOT_BOTTOM);
  });

  it("insets edge isolated points so r=2.5 dots are never clipped at 0 or width", () => {
    const geom = quotaChartGeometry([bar(0, null), bar(1, null), bar(2, 96)], [], 400);
    expect(geom.isolatedPoints).toHaveLength(1);
    const pt = geom.isolatedPoints[0]!;
    expect(pt.x).toBe(400 - QUOTA_PLOT_INSET_X);
    expect(pt.x + 2.5).toBeLessThanOrEqual(400);
    expect(pt.x - 2.5).toBeGreaterThanOrEqual(0);
    expect(pt.y + 2.5).toBeLessThanOrEqual(QUOTA_PLOT_HEIGHT);
    expect(pt.y - 2.5).toBeGreaterThanOrEqual(0);
  });

  it("carries forward quiet gaps within the same cycle as dashed + hatched estimated runs", () => {
    const geom = quotaChartGeometry(
      [
        bar(0, null),
        bar(1, 65),
        bar(2, null),
        bar(3, null),
        bar(4, 15),
        bar(5, null),
        bar(6, null),
      ],
      [],
      600,
    );

    expect(geom.slots.map((s) => s.kind)).toEqual([
      "empty",
      "observed",
      "estimated",
      "estimated",
      "observed",
      "estimated",
      "estimated",
    ]);
    expect(
      geom.slots.map((s) => (s.kind === "empty" ? null : s.remainingPct)),
    ).toEqual([null, 65, 65, 65, 15, 15, 15]);

    expect(geom.estimatedRuns).toHaveLength(2);
    expect(geom.estimatedRuns[0]?.points.map((p) => [p.index, p.remainingPct])).toEqual([
      [1, 65],
      [2, 65],
      [3, 65],
      [4, 15],
    ]);
    expect(geom.estimatedRuns[0]?.hatchPath.length).toBeGreaterThan(0);
    expect(geom.estimatedRuns[1]?.points.map((p) => [p.index, p.remainingPct])).toEqual([
      [4, 15],
      [5, 15],
      [6, 15],
    ]);

    const svg = quotaChartSvg(geom, "#111111");
    expect(findSvgIconProblem(svg)).toBeNull();
    expect(svg).toContain('stroke-dasharray="4 4"');
    expect(svg).toContain('stroke-opacity="0.22"');
    expect(svg).not.toContain("<defs");
    expect(svg).not.toContain("NaN");
  });

  it("never bridges an estimated gap across a reset boundary or past a past nextResetAtMs", () => {
    const bars = [
      bar(0, 10),
      bar(1, null),
      bar(2, null),
      bar(3, 100, { hasReset: true }),
      bar(4, 96),
      bar(5, null),
      bar(6, null),
    ];
    // nextResetAtMs falls at the start of bucket 6: bucket 5 is before reset (estimated), bucket 6 is past reset (empty).
    const nextResetAtMs = BASE + 6 * 12 * HOUR;
    const geom = quotaChartGeometry(bars, [], 600, QUOTA_PLOT_HEIGHT, nextResetAtMs);

    expect(geom.slots.map((s) => s.kind)).toEqual([
      "observed",
      "estimated",
      "estimated",
      "observed",
      "observed",
      "estimated",
      "empty",
    ]);
    // Gap before reset carries horizontally to bucket 3's x at 10% (no diagonal jump to 100%).
    expect(geom.estimatedRuns[0]?.points.map((p) => [p.index, p.remainingPct])).toEqual([
      [0, 10],
      [1, 10],
      [2, 10],
      [3, 10],
    ]);
    // Trailing gap stops before past nextResetAtMs.
    expect(geom.estimatedRuns[1]?.points.map((p) => p.index)).toEqual([4, 5]);
  });

  it("clears carry-forward when a reset event falls inside a missing bucket", () => {
    const bars = [bar(0, 20), bar(1, null), bar(2, null), bar(3, 95)];
    const resetInBucket1 = BASE + 1 * 12 * HOUR + 3 * HOUR;
    const geom = quotaChartGeometry(bars, [resetAt(resetInBucket1)], 400);

    expect(geom.slots.map((s) => s.kind)).toEqual(["observed", "empty", "empty", "observed"]);
    expect(geom.estimatedRuns).toEqual([]);
  });

  it("handles zero-remaining estimated stretches and steep upward bridges cleanly", () => {
    const geom = quotaChartGeometry(
      [bar(0, 0), bar(1, null), bar(2, 95)],
      [],
      200,
    );
    expect(geom.estimatedRuns).toHaveLength(1);
    const svg = quotaChartSvg(geom, "#d97757");
    expect(findSvgIconProblem(svg)).toBeNull();
    expect(svg).not.toContain("NaN");
  });
});

describe("ensureChartContrast", () => {
  it("keeps colors that already meet 3:1 contrast unchanged", () => {
    expect(ensureChartContrast("#111111", "#ffffff", "#111111", 3)).toBe("#111111");
    expect(ensureChartContrast("#e5e5e5", "#121212", "#f5f5f5", 3)).toBe("#e5e5e5");
  });

  it("nudges low-contrast colors toward foreground until contrast reaches 3:1", () => {
    const lightAdjusted = ensureChartContrast("#d9d9d9", "#ffffff", "#111111", 3);
    expect(lightAdjusted).not.toBe("#d9d9d9");
    expect(contrastRatio(lightAdjusted, "#ffffff") ?? 0).toBeGreaterThanOrEqual(3);

    const darkAdjusted = ensureChartContrast("#2a2a2a", "#141414", "#f5f5f5", 3);
    expect(darkAdjusted).not.toBe("#2a2a2a");
    expect(contrastRatio(darkAdjusted, "#141414") ?? 0).toBeGreaterThanOrEqual(3);
  });

  it("keeps Claude and Antigravity brand hues readable on light and dark surfaces", () => {
    const claudeLight = ensureChartContrast("#d97757", "#ffffff", "#111111", 3);
    expect(contrastRatio(claudeLight, "#ffffff") ?? 0).toBeGreaterThanOrEqual(3);

    const claudeDark = ensureChartContrast("#d97757", "#141414", "#f5f5f5", 3);
    expect(contrastRatio(claudeDark, "#141414") ?? 0).toBeGreaterThanOrEqual(3);

    const antigravityLight = ensureChartContrast("#8c7bd1", "#ffffff", "#111111", 3);
    expect(contrastRatio(antigravityLight, "#ffffff") ?? 0).toBeGreaterThanOrEqual(3);
  });
});

describe("resetLabelPlacements", () => {
  it("renders at most one Reset label on compact or narrow mobile plots", () => {
    const xs = Array.from({ length: 60 }, (_, idx) => (idx / 59) * 320);
    const compact = resetLabelPlacements({
      resetIndices: [5, 14, 16, 22, 31, 44, 55],
      count: 60,
      mode: "line",
      xs,
      plotWidth: 500,
      compact: true,
    });
    expect(compact).toHaveLength(1);
    expect(compact[0]).toEqual({
      index: 5,
      leftPx: xs[5],
      leftPct: (5 / 59) * 100,
    });

    const narrow = resetLabelPlacements({
      resetIndices: [5, 22, 44],
      count: 60,
      mode: "line",
      xs,
      plotWidth: 399,
      compact: false,
    });
    expect(narrow).toHaveLength(1);
    expect(narrow[0]?.index).toBe(5);

    // At exactly 400px, wide-plot multi-label placement activates.
    const atThreshold = resetLabelPlacements({
      resetIndices: [0, 30],
      count: 60,
      mode: "line",
      xs: Array.from({ length: 60 }, (_, idx) => (idx / 59) * 400),
      plotWidth: 400,
      compact: false,
    });
    expect(atThreshold.map((p) => p.index)).toEqual([0, 30]);
    expect(atThreshold[0]?.leftPx).toBe(0);
  });

  it("drops overlapping Reset labels on wide plots and clamps near the right edge", () => {
    const xs = Array.from({ length: 60 }, (_, idx) => (idx / 59) * 600);
    const placed = resetLabelPlacements({
      resetIndices: [5, 7, 18, 20, 58, 59],
      count: 60,
      mode: "line",
      xs,
      plotWidth: 600,
    });
    expect(placed.map((p) => p.index)).toEqual([5, 18, 58]);
    expect(placed[0]?.leftPx).toBeCloseTo(xs[5]!, 5);
    expect(placed[2]?.leftPx).toBe(600 - 36);

    // Exact 48px minimum gap keeps the second label; 47px drops it.
    const exactGap = resetLabelPlacements({
      resetIndices: [0, 1],
      count: 2,
      mode: "line",
      xs: [10, 58],
      plotWidth: 500,
    });
    expect(exactGap.map((p) => p.index)).toEqual([0, 1]);

    const barMeasured = resetLabelPlacements({
      resetIndices: [1, 5, 9],
      count: 10,
      mode: "bar",
      xs: [999, 999, 999],
      plotWidth: 500,
    });
    expect(barMeasured).toEqual([
      { index: 1, leftPx: 50, leftPct: 10 },
      { index: 5, leftPx: 250, leftPct: 50 },
      { index: 9, leftPx: 450, leftPct: 88 },
    ]);
  });

  it("handles single-bucket lines, unmeasured widths, and empty inputs", () => {
    expect(
      resetLabelPlacements({
        resetIndices: [],
        count: 10,
        mode: "bar",
        xs: [],
        plotWidth: 500,
      }),
    ).toEqual([]);
    expect(
      resetLabelPlacements({
        resetIndices: [0],
        count: 0,
        mode: "line",
        xs: [],
        plotWidth: 500,
      }),
    ).toEqual([]);
    expect(
      resetLabelPlacements({
        resetIndices: [0],
        count: 1,
        mode: "line",
        xs: [],
        plotWidth: 500,
      }),
    ).toEqual([{ index: 0, leftPx: 250, leftPct: 50 }]);

    const unmeasured = resetLabelPlacements({
      resetIndices: [1, 2, 5, 9],
      count: 10,
      mode: "bar",
      xs: [],
      plotWidth: 0,
    });
    expect(unmeasured).toEqual([
      { index: 1, leftPct: 10 },
      { index: 5, leftPct: 50 },
      { index: 9, leftPct: 88 },
    ]);
  });
});
