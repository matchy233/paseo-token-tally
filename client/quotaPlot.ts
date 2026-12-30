// What the quota history plots share: the drawable area, percentages and reset reasons.
import type { QuotaBarPoint, QuotaResetReason } from "../shared/contracts/quota.js";
import { linePathOf, type Point, svgCoord } from "./chart.js";
import type { LimitDisplayMode } from "./limits.js";

export const QUOTA_PLOT_TOP = 6;
export const QUOTA_PLOT_BOTTOM = 4;
export const QUOTA_PLOT_INSET_X = 4;

export const finitePct = (value: number | null | undefined): number | null =>
  typeof value === "number" && Number.isFinite(value) ? Math.max(0, Math.min(100, value)) : null;

/** The drawable part of a plot, and where a remaining percentage sits in it. */
export function plotFrame(
  width: number,
  height: number,
  defaultHeight: number,
  displayMode: LimitDisplayMode,
) {
  const safeWidth = width > 0 && Number.isFinite(width) ? width : 0;
  const safeHeight = height > 0 && Number.isFinite(height) ? height : defaultHeight;
  const insetX = safeWidth > QUOTA_PLOT_INSET_X * 2 ? QUOTA_PLOT_INSET_X : 0;
  const drawableHeight = Math.max(1, safeHeight - QUOTA_PLOT_TOP - QUOTA_PLOT_BOTTOM);
  return {
    width: safeWidth,
    height: safeHeight,
    insetX,
    drawableWidth: safeWidth - insetX * 2,
    baselineY: safeHeight - QUOTA_PLOT_BOTTOM,
    toY: (remainingPct: number) => {
      const shown = displayMode === "used" ? 100 - remainingPct : remainingPct;
      return QUOTA_PLOT_TOP + (1 - shown / 100) * drawableHeight;
    },
  };
}

export function areaPathOf(points: readonly Point[], baselineY: number): string {
  if (points.length < 2) return "";
  const bottom = ({ x }: Point) => svgCoord({ x, y: baselineY });
  return `${linePathOf(points)} L${bottom(points.at(-1)!)} L${bottom(points[0]!)} Z`;
}

/** Why a bucket was reset; a reset without a reason counts as a scheduled one. */
export const namedReasons = (bar: QuotaBarPoint): readonly QuotaResetReason[] =>
  bar.hasReset && bar.resetReasons.length === 0 ? ["scheduled"] : bar.resetReasons;

/** Names a bucket that was reset for several reasons. */
export const strongestReason = (reasons: ReadonlySet<QuotaResetReason>) =>
  (["credit_redeemed", "rebound", "scheduled"] as const).find((reason) => reasons.has(reason));
