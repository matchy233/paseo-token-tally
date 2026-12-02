import type { PluginTheme } from "@getpaseo/plugin";
import type { UsageProvider } from "../shared/usage.js";
import { metricValue, type ModelTotals, type UsageMetric } from "./aggregate.js";
import { type ProjectRow, rankRows } from "./breakdown.js";
import { providerColors } from "./providers.js";

export const DEFAULT_MAX_SLICES = 6;
export const DONUT_PADDING = 4;
const ACTIVE_EXPAND = 3;
const FULL_CIRCLE = Math.PI * 2;
const FULL_CIRCLE_EPSILON = 1e-4;
const ACCENT_COLLISION_DISTANCE = 0.14;

const PROVIDER_STEP_WEIGHTS = [1, 0.74, 0.54, 0.38, 0.26] as const;
const PROJECT_PALETTE = [
  "#2a9d8f",
  "#d97757",
  "#8c7bd1",
  "#d49b35",
  "#c95d84",
  "#5b9bbd",
  "#65a34e",
] as const;

type Rgb = readonly [number, number, number];
type Oklab = readonly [number, number, number];

interface RawSlice {
  readonly kind: "item" | "other";
  readonly id: string;
  readonly itemKey: string | null;
  readonly label: string;
  readonly provider?: UsageProvider;
  readonly count: number;
  readonly value: number;
  readonly costUsd: number;
  readonly totalTokens: number;
  readonly color: string;
}

export type DonutSlice =
  | {
      readonly kind: "item";
      readonly id: string;
      readonly itemKey: string;
      readonly label: string;
      readonly provider?: UsageProvider;
      readonly value: number;
      readonly share: number;
      readonly costUsd: number;
      readonly totalTokens: number;
      readonly color: string;
      readonly startAngle: number;
      readonly endAngle: number;
    }
  | {
      readonly kind: "other";
      readonly id: "__other__";
      readonly label: string;
      readonly count: number;
      readonly value: number;
      readonly share: number;
      readonly costUsd: number;
      readonly totalTokens: number;
      readonly color: string;
      readonly startAngle: number;
      readonly endAngle: number;
    };

export interface DonutGeometry {
  readonly total: number;
  readonly slices: readonly DonutSlice[];
}

const HEX = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i;
const RGB = /^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*(?:,\s*[\d.]+\s*)?\)$/i;

function parseRgb(color: string): Rgb | null {
  const hex = HEX.exec(color)?.[1];
  if (hex) {
    const full = hex.length === 3 ? [...hex].map((d) => d + d).join("") : hex;
    return [
      Number.parseInt(full.slice(0, 2), 16),
      Number.parseInt(full.slice(2, 4), 16),
      Number.parseInt(full.slice(4, 6), 16),
    ];
  }
  const rgb = RGB.exec(color);
  if (!rgb) return null;
  return [Number(rgb[1]), Number(rgb[2]), Number(rgb[3])];
}

function srgbToLinear(channel: number): number {
  const v = channel / 255;
  return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
}

function linearToSrgbByte(linear: number): number {
  const clamped = Math.min(1, Math.max(0, linear));
  const v = clamped <= 0.0031308 ? 12.92 * clamped : 1.055 * clamped ** (1 / 2.4) - 0.055;
  return Math.round(Math.min(1, Math.max(0, v)) * 255);
}

function rgbToOklab([r8, g8, b8]: Rgb): Oklab {
  const r = srgbToLinear(r8);
  const g = srgbToLinear(g8);
  const b = srgbToLinear(b8);
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ];
}

function oklabToHex([L, a, b]: Oklab): string {
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  const r = linearToSrgbByte(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s);
  const g = linearToSrgbByte(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s);
  const bl = linearToSrgbByte(-0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s);
  return `#${[r, g, bl].map((byte) => byte.toString(16).padStart(2, "0")).join("")}`;
}

function oklabDistance(left: Oklab, right: Oklab): number {
  return Math.hypot(left[0] - right[0], left[1] - right[1], left[2] - right[2]);
}

/** Perceptual OKLab mix (`weight` = 1 keeps `base`, 0 reaches `target`). */
export function mixOklab(base: string, target: string, weight: number): string {
  const t = Math.min(1, Math.max(0, weight));
  const from = parseRgb(base);
  const to = parseRgb(target);
  if (!from || !to) return base;
  if (t === 1) return oklabToHex(rgbToOklab(from));
  if (t === 0) return oklabToHex(rgbToOklab(to));
  const labFrom = rgbToOklab(from);
  const labTo = rgbToOklab(to);
  return oklabToHex([
    labTo[0] + (labFrom[0] - labTo[0]) * t,
    labTo[1] + (labFrom[1] - labTo[1]) * t,
    labTo[2] + (labFrom[2] - labTo[2]) * t,
  ]);
}

function otherColor(theme: PluginTheme): string {
  return mixOklab(theme.colors.foregroundMuted, theme.colors.surface0, 0.48);
}

function stepWeight(weights: readonly number[], index: number): number {
  return weights[Math.min(index, weights.length - 1)] ?? 0.25;
}

function projectPaletteColors(theme: PluginTheme): readonly string[] {
  const accentRgb = parseRgb(theme.colors.accent);
  const accentLab = accentRgb ? rgbToOklab(accentRgb) : null;
  const others = PROJECT_PALETTE.filter((swatch) => {
    if (!accentLab) return true;
    const rgb = parseRgb(swatch);
    return !rgb || oklabDistance(accentLab, rgbToOklab(rgb)) >= ACCENT_COLLISION_DISTANCE;
  });
  return [theme.colors.accent, ...others];
}

function assignAngles(raw: readonly RawSlice[]): DonutGeometry {
  const total = raw.reduce((sum, slice) => sum + slice.value, 0);
  if (total <= 0) return { total: 0, slices: [] };
  let cursor = 0;
  const slices: DonutSlice[] = raw.map((entry, index) => {
    const share = entry.value / total;
    const startAngle = cursor;
    const endAngle = index === raw.length - 1 ? FULL_CIRCLE : cursor + share * FULL_CIRCLE;
    cursor = endAngle;
    if (entry.kind === "other") {
      return {
        kind: "other",
        id: "__other__",
        label: entry.label,
        count: entry.count,
        value: entry.value,
        share,
        costUsd: entry.costUsd,
        totalTokens: entry.totalTokens,
        color: entry.color,
        startAngle,
        endAngle,
      };
    }
    return {
      kind: "item",
      id: entry.id,
      itemKey: entry.itemKey ?? entry.id,
      label: entry.label,
      ...(entry.provider ? { provider: entry.provider } : {}),
      value: entry.value,
      share,
      costUsd: entry.costUsd,
      totalTokens: entry.totalTokens,
      color: entry.color,
      startAngle,
      endAngle,
    };
  });
  return { total, slices };
}

function collapseTail<Item>(
  ranked: readonly Item[],
  maxSlices: number,
  toItem: (item: Item, index: number) => RawSlice,
  summarizeTail: (tail: readonly Item[]) => RawSlice,
): readonly RawSlice[] {
  const visibleCount = ranked.length > maxSlices + 1 ? maxSlices : ranked.length;
  const head = ranked.slice(0, visibleCount).map(toItem);
  const tail = ranked.slice(visibleCount);
  return tail.length > 0 ? [...head, summarizeTail(tail)] : head;
}

function tailTotals<Item extends { readonly costUsd: number; readonly totalTokens: number }>(
  tail: readonly Item[],
  metric: UsageMetric,
  color: string,
): RawSlice {
  const costUsd = tail.reduce((sum, entry) => sum + entry.costUsd, 0);
  const totalTokens = tail.reduce((sum, entry) => sum + entry.totalTokens, 0);
  return {
    kind: "other",
    id: "__other__",
    itemKey: null,
    label: `Other (${tail.length})`,
    count: tail.length,
    value: metricValue({ costUsd, totalTokens }, metric),
    costUsd,
    totalTokens,
    color,
  };
}

export function modelDonutGeometry({
  models,
  metric,
  theme,
  maxSlices = DEFAULT_MAX_SLICES,
}: {
  readonly models: readonly ModelTotals[];
  readonly metric: UsageMetric;
  readonly theme: PluginTheme;
  readonly maxSlices?: number;
}): DonutGeometry {
  const colors = providerColors(theme);
  const ranked = rankRows(models, metric).filter((entry) => metricValue(entry, metric) > 0);
  const seenByProvider = new Map<UsageProvider, number>();
  const raw = collapseTail(
    ranked,
    maxSlices,
    (entry) => {
      const rankWithinProvider = seenByProvider.get(entry.provider) ?? 0;
      seenByProvider.set(entry.provider, rankWithinProvider + 1);
      const key = `${entry.provider}:${entry.model}`;
      return {
        kind: "item",
        id: key,
        itemKey: key,
        label: entry.model,
        provider: entry.provider,
        count: 1,
        value: metricValue(entry, metric),
        costUsd: entry.costUsd,
        totalTokens: entry.totalTokens,
        color: mixOklab(
          colors[entry.provider],
          theme.colors.surface0,
          stepWeight(PROVIDER_STEP_WEIGHTS, rankWithinProvider),
        ),
      };
    },
    (tail) => tailTotals(tail, metric, otherColor(theme)),
  );
  return assignAngles(raw);
}

export function projectDonutGeometry({
  projects,
  metric,
  theme,
  maxSlices = DEFAULT_MAX_SLICES,
}: {
  readonly projects: readonly ProjectRow[];
  readonly metric: UsageMetric;
  readonly theme: PluginTheme;
  readonly maxSlices?: number;
}): DonutGeometry {
  const ranked = rankRows(projects, metric).filter((entry) => metricValue(entry, metric) > 0);
  const palette = projectPaletteColors(theme);
  const raw = collapseTail(
    ranked,
    maxSlices,
    (entry, index) => ({
      kind: "item",
      id: entry.key,
      itemKey: entry.key,
      label: entry.name,
      count: 1,
      value: metricValue(entry, metric),
      costUsd: entry.costUsd,
      totalTokens: entry.totalTokens,
      color: palette[index % palette.length] ?? theme.colors.accent,
    }),
    (tail) => tailTotals(tail, metric, otherColor(theme)),
  );
  return assignAngles(raw);
}

function polarPoint(cx: number, cy: number, radius: number, angle: number): string {
  const rad = angle - Math.PI / 2;
  return `${(cx + radius * Math.cos(rad)).toFixed(2)},${(cy + radius * Math.sin(rad)).toFixed(2)}`;
}

function arcPath(
  cx: number,
  cy: number,
  outerRadius: number,
  innerRadius: number,
  startAngle: number,
  endAngle: number,
): string {
  const large = endAngle - startAngle > Math.PI ? 1 : 0;
  const oStart = polarPoint(cx, cy, outerRadius, startAngle);
  const oEnd = polarPoint(cx, cy, outerRadius, endAngle);
  const iEnd = polarPoint(cx, cy, innerRadius, endAngle);
  const iStart = polarPoint(cx, cy, innerRadius, startAngle);
  return `M${oStart} A${outerRadius.toFixed(2)},${outerRadius.toFixed(2)} 0 ${large},1 ${oEnd} L${iEnd} A${innerRadius.toFixed(2)},${innerRadius.toFixed(2)} 0 ${large},0 ${iStart} Z`;
}

export function donutSvg({
  slices,
  size,
  innerRatio,
  separatorColor,
  activeId,
}: {
  readonly slices: readonly DonutSlice[];
  readonly size: number;
  readonly innerRatio: number;
  readonly separatorColor: string;
  readonly activeId: string | null;
}): string {
  const cx = size / 2;
  const cy = size / 2;
  const outer = size / 2 - DONUT_PADDING;
  const inner = outer * innerRatio;
  const shapes = slices.map((slice) => {
    const isActive = activeId !== null && slice.id === activeId;
    const opacity = activeId === null || isActive ? 1 : 0.35;
    const radius = isActive ? outer + ACTIVE_EXPAND : outer;
    const sweep = slice.endAngle - slice.startAngle;
    if (sweep >= FULL_CIRCLE - FULL_CIRCLE_EPSILON) {
      const mid = (radius + inner) / 2;
      const strokeWidth = radius - inner;
      return `<circle cx="${cx.toFixed(2)}" cy="${cy.toFixed(2)}" r="${mid.toFixed(2)}" fill="none" stroke="${slice.color}" stroke-width="${strokeWidth.toFixed(2)}" stroke-opacity="${opacity}"/>`;
    }
    const d = arcPath(cx, cy, radius, inner, slice.startAngle, slice.endAngle);
    return `<path d="${d}" fill="${slice.color}" fill-opacity="${opacity}" stroke="${separatorColor}" stroke-width="1.5" stroke-linejoin="round"/>`;
  });
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size} ${size}">${shapes.join("")}</svg>`;
}

export function donutSliceAt({
  x,
  y,
  size,
  innerRatio,
  slices,
}: {
  readonly x: number;
  readonly y: number;
  readonly size: number;
  readonly innerRatio: number;
  readonly slices: readonly DonutSlice[];
}): DonutSlice | null {
  if (slices.length === 0 || size <= 0) return null;
  const cx = size / 2;
  const cy = size / 2;
  const outer = size / 2 - DONUT_PADDING;
  const inner = outer * innerRatio;
  const dx = x - cx;
  const dy = y - cy;
  const distance = Math.hypot(dx, dy);
  if (distance < inner - 4 || distance > outer + 6) return null;
  const angle = (Math.atan2(dy, dx) + Math.PI / 2 + FULL_CIRCLE) % FULL_CIRCLE;
  return (
    slices.find((slice) => angle >= slice.startAngle && angle < slice.endAngle) ??
    slices.at(-1) ??
    null
  );
}

/** Maps a hovered breakdown row key to its donut slice ID, falling back to the Other bucket. */
export function sliceIdForKey(geometry: DonutGeometry, key: string | null): string | null {
  if (key === null) return null;
  if (geometry.slices.some((slice) => slice.id === key)) return key;
  return geometry.slices.some((slice) => slice.kind === "other") ? "__other__" : null;
}

export type DonutPressAction =
  | { readonly kind: "clear" }
  | { readonly kind: "highlight"; readonly id: string }
  | { readonly kind: "open"; readonly itemKey: string };

/** Resolves a press on the donut ring: hover-click or second tap opens item details; first tap highlights. */
export function resolveDonutPress({
  hit,
  hoveringRing,
  activeId,
}: {
  readonly hit: DonutSlice | null;
  readonly hoveringRing: boolean;
  readonly activeId: string | null;
}): DonutPressAction {
  if (!hit) return { kind: "clear" };
  if (hit.kind === "item" && (hoveringRing || activeId === hit.id)) {
    return { kind: "open", itemKey: hit.itemKey };
  }
  return { kind: "highlight", id: hit.id };
}
