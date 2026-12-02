import type { UsageProvider } from "../shared/usage.js";
import {
  metricValue,
  modelKey,
  type ModelTotals,
  type PeriodTotals,
  type UsageMetric,
} from "./aggregate.js";
import { type ProjectRow, rankRows } from "./breakdown.js";
import { aggregateDayparts, type DaypartBoundaries } from "./dayparts.js";
import { parseRgb, type Rgb } from "./glass.js";

export const DEFAULT_MAX_SLICES = 6;
export const DONUT_PADDING = 4;
const ACTIVE_EXPAND = 3;
const FULL_CIRCLE = Math.PI * 2;
const FULL_CIRCLE_EPSILON = 1e-4;
const ACCENT_COLLISION_DISTANCE = 0.14;

const PROVIDER_STEP_WEIGHTS = [1, 0.85, 0.71, 0.58, 0.46, 0.35, 0.25] as const;
const PROJECT_PALETTE = [
  "#2a9d8f",
  "#d97757",
  "#8c7bd1",
  "#d49b35",
  "#c95d84",
  "#5b9bbd",
  "#65a34e",
  "#e06d53",
  "#4f7cac",
  "#b5835a",
] as const;

type Oklab = readonly [number, number, number];
const EMPTY_KEYS: ReadonlySet<string> = new Set();

interface RawSlice {
  readonly kind: "item" | "group" | "other";
  readonly id: string;
  readonly itemKey: string | null;
  readonly memberKeys: readonly string[];
  readonly label: string;
  readonly sublabel?: string;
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
      readonly sublabel?: string;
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
      readonly kind: "group";
      readonly id: string;
      readonly label: string;
      readonly sublabel?: string;
      readonly memberKeys: readonly string[];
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
      readonly sublabel?: string;
      readonly count: number;
      readonly memberKeys: readonly string[];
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

function otherColor(mutedColor: string, surfaceColor: string): string {
  return mixOklab(mutedColor, surfaceColor, 0.48);
}

function stepWeight(weights: readonly number[], index: number): number {
  return weights[Math.min(index, weights.length - 1)] ?? 0.25;
}

function minLabDistance(candidate: Oklab, chosen: readonly Oklab[]): number {
  let closest = Number.POSITIVE_INFINITY;
  for (const lab of chosen) {
    const distance = oklabDistance(candidate, lab);
    if (distance < closest) closest = distance;
  }
  return closest;
}

function projectPaletteColors(accentColor: string, needed: number): readonly string[] {
  const accentRgb = parseRgb(accentColor);
  const accentLab = accentRgb ? rgbToOklab(accentRgb) : null;
  const parsed = PROJECT_PALETTE.map((swatch) => {
    const rgb = parseRgb(swatch);
    return { swatch, lab: rgb ? rgbToOklab(rgb) : null };
  });
  const separated = parsed.filter(
    (entry) =>
      !accentLab || !entry.lab || oklabDistance(accentLab, entry.lab) >= ACCENT_COLLISION_DISTANCE,
  );
  const colors = [accentColor, ...separated.map((entry) => entry.swatch)];
  if (colors.length >= needed) return colors;

  const chosenLabs = [accentLab, ...separated.map((entry) => entry.lab)].filter(
    (lab): lab is Oklab => lab !== null,
  );
  const skipped = parsed.filter((entry) => !colors.includes(entry.swatch));
  skipped.sort((left, right) => {
    const leftDist = left.lab ? minLabDistance(left.lab, chosenLabs) : 0;
    const rightDist = right.lab ? minLabDistance(right.lab, chosenLabs) : 0;
    return rightDist - leftDist;
  });
  return [...colors, ...skipped.map((entry) => entry.swatch)];
}

function toDonutSlice(
  entry: RawSlice,
  share: number,
  startAngle: number,
  endAngle: number,
): DonutSlice {
  const base = {
    label: entry.label,
    ...(entry.sublabel ? { sublabel: entry.sublabel } : {}),
    value: entry.value,
    share,
    costUsd: entry.costUsd,
    totalTokens: entry.totalTokens,
    color: entry.color,
    startAngle,
    endAngle,
  };
  if (entry.kind === "other") {
    return { kind: "other", id: "__other__", count: entry.count, memberKeys: entry.memberKeys, ...base };
  }
  if (entry.kind === "group") {
    return { kind: "group", id: entry.id, memberKeys: entry.memberKeys, ...base };
  }
  return {
    kind: "item",
    id: entry.id,
    itemKey: entry.itemKey ?? entry.id,
    ...(entry.provider ? { provider: entry.provider } : {}),
    ...base,
  };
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
    return toDonutSlice(entry, share, startAngle, endAngle);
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
  keyOf: (item: Item) => string,
): RawSlice {
  const costUsd = tail.reduce((sum, entry) => sum + entry.costUsd, 0);
  const totalTokens = tail.reduce((sum, entry) => sum + entry.totalTokens, 0);
  return {
    kind: "other",
    id: "__other__",
    itemKey: null,
    memberKeys: tail.map(keyOf),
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
  providerColors,
  surfaceColor,
  mutedColor,
  maxSlices = DEFAULT_MAX_SLICES,
}: {
  readonly models: readonly ModelTotals[];
  readonly metric: UsageMetric;
  readonly providerColors: Readonly<Record<UsageProvider, string>>;
  readonly surfaceColor: string;
  readonly mutedColor: string;
  readonly maxSlices?: number;
}): DonutGeometry {
  const ranked = rankRows(models, metric).filter((entry) => metricValue(entry, metric) > 0);
  const seenByProvider = new Map<UsageProvider, number>();
  const raw = collapseTail(
    ranked,
    maxSlices,
    (entry) => {
      const rankWithinProvider = seenByProvider.get(entry.provider) ?? 0;
      seenByProvider.set(entry.provider, rankWithinProvider + 1);
      const key = modelKey(entry);
      return {
        kind: "item",
        id: key,
        itemKey: key,
        memberKeys: [],
        label: entry.model,
        provider: entry.provider,
        count: 1,
        value: metricValue(entry, metric),
        costUsd: entry.costUsd,
        totalTokens: entry.totalTokens,
        color: mixOklab(
          providerColors[entry.provider],
          surfaceColor,
          stepWeight(PROVIDER_STEP_WEIGHTS, rankWithinProvider),
        ),
      };
    },
    (tail) => tailTotals(tail, metric, otherColor(mutedColor, surfaceColor), modelKey),
  );
  return assignAngles(raw);
}

export function projectDonutGeometry({
  projects,
  metric,
  accentColor,
  surfaceColor,
  mutedColor,
  maxSlices = DEFAULT_MAX_SLICES,
}: {
  readonly projects: readonly ProjectRow[];
  readonly metric: UsageMetric;
  readonly accentColor: string;
  readonly surfaceColor: string;
  readonly mutedColor: string;
  readonly maxSlices?: number;
}): DonutGeometry {
  const ranked = rankRows(projects, metric).filter((entry) => metricValue(entry, metric) > 0);
  const visibleCount = ranked.length > maxSlices + 1 ? maxSlices : ranked.length;
  const palette = projectPaletteColors(accentColor, visibleCount);
  const raw = collapseTail(
    ranked,
    maxSlices,
    (entry, index) => ({
      kind: "item",
      id: entry.key,
      itemKey: entry.key,
      memberKeys: [],
      label: entry.name,
      count: 1,
      value: metricValue(entry, metric),
      costUsd: entry.costUsd,
      totalTokens: entry.totalTokens,
      color: palette[index % palette.length] ?? accentColor,
    }),
    (tail) =>
      tailTotals(tail, metric, otherColor(mutedColor, surfaceColor), (entry) => entry.key),
  );
  return assignAngles(raw);
}

export function daypartDonutGeometry({
  periods,
  boundaries,
  metric,
}: {
  readonly periods: readonly PeriodTotals[];
  readonly boundaries: DaypartBoundaries;
  readonly metric: UsageMetric;
}): DonutGeometry {
  const raw: RawSlice[] = aggregateDayparts(periods, boundaries, metric)
    .filter((entry) => entry.value > 0)
    .map((entry) => ({
      kind: "group",
      id: entry.id,
      itemKey: null,
      memberKeys: entry.periodKeys,
      label: entry.label,
      sublabel: entry.shortRange,
      count: entry.periodKeys.length,
      value: entry.value,
      costUsd: entry.costUsd,
      totalTokens: entry.totalTokens,
      color: entry.color,
    }));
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
  if (slices.length === 0 || size <= 0 || !Number.isFinite(x) || !Number.isFinite(y)) return null;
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

/** Maps a hovered breakdown row key to its donut slice ID, matching group/Other slices only when included. */
export function sliceIdForKey(geometry: DonutGeometry, key: string | null): string | null {
  if (key === null) return null;
  if (geometry.slices.some((slice) => slice.id === key)) return key;
  const member = geometry.slices.find(
    (slice) => "memberKeys" in slice && slice.memberKeys.includes(key),
  );
  return member ? member.id : null;
}

/** Maps an active donut/table selection to the breakdown row keys that should highlight. */
export function activeItemKeys(
  geometry: DonutGeometry | null,
  activeId: string | null,
): ReadonlySet<string> {
  if (activeId === null) return EMPTY_KEYS;
  const slice = geometry?.slices.find((entry) => entry.id === activeId);
  if (slice && "memberKeys" in slice) return new Set(slice.memberKeys);
  return new Set([activeId]);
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
