import type { UsageProvider } from "../shared/usage.js";
import {
  type Amount,
  metricValue,
  modelKey,
  type ModelTotals,
  type UsageMetric,
} from "./aggregate.js";
import { type ProjectRow, rankRows } from "./breakdown.js";
import { partIdForKey, partKeys } from "./chart.js";
import { parseRgb } from "./glass.js";
import { PROJECT_PALETTE } from "./palette.js";

export const DEFAULT_MAX_SLICES = 6;
export const DONUT_PADDING = 4;
const ACTIVE_EXPAND = 3;
const FULL_CIRCLE = Math.PI * 2;
const FULL_CIRCLE_EPSILON = 1e-4;
const ACCENT_COLLISION_DISTANCE = 0.14;
const PROVIDER_STEP_WEIGHTS = [1, 0.85, 0.71, 0.58, 0.46, 0.35, 0.25];

interface SliceFigures {
  readonly label: string;
  readonly value: number;
  readonly share: number;
  readonly costUsd: number;
  readonly totalTokens: number;
  readonly color: string;
  readonly startAngle: number;
  readonly endAngle: number;
}

export type DonutSlice =
  | (SliceFigures & {
      readonly kind: "item";
      readonly id: string;
      readonly itemKey: string;
      readonly provider?: UsageProvider;
    })
  | (SliceFigures & {
      readonly kind: "other";
      readonly id: "__other__";
      readonly count: number;
      readonly memberKeys: readonly string[];
    });

export interface DonutGeometry {
  readonly total: number;
  readonly slices: readonly DonutSlice[];
}

type Oklab = readonly [number, number, number];

function srgbToLinear(channel: number): number {
  const v = channel / 255;
  return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
}

function linearToHexByte(linear: number): string {
  const v = Math.min(1, Math.max(0, linear));
  const srgb = v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055;
  return Math.round(srgb * 255)
    .toString(16)
    .padStart(2, "0");
}

function oklabOf(color: string): Oklab | null {
  const rgb = parseRgb(color);
  if (!rgb) return null;
  const [r, g, b] = [srgbToLinear(rgb[0]), srgbToLinear(rgb[1]), srgbToLinear(rgb[2])];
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
  return `#${[
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ]
    .map(linearToHexByte)
    .join("")}`;
}

const distance = (left: Oklab, right: Oklab) =>
  Math.hypot(left[0] - right[0], left[1] - right[1], left[2] - right[2]);

/** Perceptual OKLab mix (`weight` = 1 keeps `base`, 0 reaches `target`). */
export function mixOklab(base: string, target: string, weight: number): string {
  const [from, to] = [oklabOf(base), oklabOf(target)];
  if (!from || !to) return base;
  const t = Math.min(1, Math.max(0, weight));
  const mix = (index: 0 | 1 | 2) => to[index] + (from[index] - to[index]) * t;
  return oklabToHex([mix(0), mix(1), mix(2)]);
}

/** The accent and the palette, with colors too near the accent only where `needed`, farthest first. */
function projectColors(accent: string, needed: number): readonly string[] {
  const own = oklabOf(accent);
  const palette = PROJECT_PALETTE.map((color) => ({ color, lab: oklabOf(color)! }));
  const apart = palette.filter(
    ({ lab }) => !own || distance(own, lab) >= ACCENT_COLLISION_DISTANCE,
  );
  const colors = [accent, ...apart.map(({ color }) => color)];
  if (!own || colors.length >= needed) return colors;
  const closest = ({ lab }: { readonly lab: Oklab }) =>
    Math.min(distance(own, lab), ...apart.map((other) => distance(other.lab, lab)));
  const near = palette
    .filter(({ color }) => !colors.includes(color))
    .sort((left, right) => closest(right) - closest(left));
  return [...colors, ...near.map(({ color }) => color)];
}

interface SliceLook {
  readonly label: string;
  readonly color: string;
  readonly provider?: UsageProvider;
}

/** The largest items get a slice each, and those after `maxSlices` one together. */
function donutGeometry<Item extends Amount>({
  items,
  keyOf,
  looks,
  metric,
  surfaceColor,
  mutedColor,
  maxSlices = DEFAULT_MAX_SLICES,
}: {
  readonly items: readonly Item[];
  readonly keyOf: (item: Item) => string;
  /** How each item looks when `count` of them have their own slice. */
  readonly looks: (count: number) => (item: Item, index: number) => SliceLook;
  readonly metric: UsageMetric;
  readonly surfaceColor: string;
  readonly mutedColor: string;
  readonly maxSlices?: number;
}): DonutGeometry {
  const ranked = rankRows(items, metric).filter((item) => metricValue(item, metric) > 0);
  const own = ranked.length > maxSlices + 1 ? maxSlices : ranked.length;
  const tail = ranked.slice(own);
  const lookOf = looks(own);
  const figures = ({ costUsd, totalTokens }: Amount) => ({
    value: metricValue({ costUsd, totalTokens }, metric),
    costUsd,
    totalTokens,
  });
  const parts = [
    ...ranked.slice(0, own).map((item, index) => {
      const key = keyOf(item);
      return {
        kind: "item" as const,
        id: key,
        itemKey: key,
        ...lookOf(item, index),
        ...figures(item),
      };
    }),
    ...(tail.length === 0
      ? []
      : [
          {
            kind: "other" as const,
            id: "__other__" as const,
            label: `Other (${tail.length})`,
            count: tail.length,
            memberKeys: tail.map(keyOf),
            color: mixOklab(mutedColor, surfaceColor, 0.48),
            ...figures({
              costUsd: tail.reduce((sum, { costUsd }) => sum + costUsd, 0),
              totalTokens: tail.reduce((sum, { totalTokens }) => sum + totalTokens, 0),
            }),
          },
        ]),
  ];
  const total = parts.reduce((sum, { value }) => sum + value, 0);
  let angle = 0;
  const slices = parts.map((part, index) => {
    const share = part.value / total;
    const startAngle = angle;
    angle = index === parts.length - 1 ? FULL_CIRCLE : angle + share * FULL_CIRCLE;
    return { ...part, share, startAngle, endAngle: angle };
  });
  return { total, slices };
}

export function modelDonutGeometry({
  models,
  providerColors,
  ...options
}: {
  readonly models: readonly ModelTotals[];
  readonly metric: UsageMetric;
  readonly providerColors: Readonly<Record<UsageProvider, string>>;
  readonly surfaceColor: string;
  readonly mutedColor: string;
  readonly maxSlices?: number;
}): DonutGeometry {
  const looks = () => {
    const seen = new Map<UsageProvider, number>();
    return ({ model, provider }: ModelTotals) => {
      const rank = seen.get(provider) ?? 0;
      seen.set(provider, rank + 1);
      const weight = PROVIDER_STEP_WEIGHTS[rank] ?? PROVIDER_STEP_WEIGHTS.at(-1)!;
      const color = mixOklab(providerColors[provider], options.surfaceColor, weight);
      return { label: model, provider, color };
    };
  };
  return donutGeometry({ ...options, items: models, keyOf: modelKey, looks });
}

export function projectDonutGeometry({
  projects,
  accentColor,
  ...options
}: {
  readonly projects: readonly ProjectRow[];
  readonly metric: UsageMetric;
  readonly accentColor: string;
  readonly surfaceColor: string;
  readonly mutedColor: string;
  readonly maxSlices?: number;
}): DonutGeometry {
  const looks = (count: number) => {
    const colors = projectColors(accentColor, count);
    return ({ name }: ProjectRow, index: number) => ({
      label: name,
      color: colors[index % colors.length]!,
    });
  };
  return donutGeometry({ ...options, items: projects, keyOf: ({ key }) => key, looks });
}

function ringOf(size: number, innerRatio: number) {
  const centre = size / 2;
  const outer = centre - DONUT_PADDING;
  return { centre, outer, inner: outer * innerRatio };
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
  const { centre, outer, inner } = ringOf(size, innerRatio);
  const at = (radius: number, angle: number) =>
    [Math.cos(angle - Math.PI / 2), Math.sin(angle - Math.PI / 2)]
      .map((side) => (centre + radius * side).toFixed(2))
      .join(",");
  const shapes = slices.map(({ id, color, startAngle, endAngle }) => {
    const radius = id === activeId ? outer + ACTIVE_EXPAND : outer;
    const opacity = activeId === null || id === activeId ? 1 : 0.35;
    const sweep = endAngle - startAngle;
    if (sweep >= FULL_CIRCLE - FULL_CIRCLE_EPSILON) {
      const middle = centre.toFixed(2);
      return `<circle cx="${middle}" cy="${middle}" r="${((radius + inner) / 2).toFixed(2)}" fill="none" stroke="${color}" stroke-width="${(radius - inner).toFixed(2)}" stroke-opacity="${opacity}"/>`;
    }
    const arc = (r: number, direction: 0 | 1, end: number) =>
      `A${r.toFixed(2)},${r.toFixed(2)} 0 ${sweep > Math.PI ? 1 : 0},${direction} ${at(r, end)}`;
    const path = `M${at(radius, startAngle)} ${arc(radius, 1, endAngle)} L${at(inner, endAngle)} ${arc(inner, 0, startAngle)} Z`;
    return `<path d="${path}" fill="${color}" fill-opacity="${opacity}" stroke="${separatorColor}" stroke-width="1.5" stroke-linejoin="round"/>`;
  });
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size} ${size}">${shapes.join("")}</svg>`;
}

/** One expanded slice to lie over a dimmed ring, so that a hover never draws the whole ring again. */
export function donutActiveSliceSvg({
  slice,
  ...ring
}: {
  readonly slice: DonutSlice;
  readonly size: number;
  readonly innerRatio: number;
  readonly separatorColor: string;
}): string {
  return donutSvg({ ...ring, slices: [slice], activeId: slice.id });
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
  const { centre, outer, inner } = ringOf(size, innerRatio);
  const [dx, dy] = [x - centre, y - centre];
  const reach = Math.hypot(dx, dy);
  if (size <= 0 || !(reach >= inner - 4 && reach <= outer + 6)) return null;
  const angle = (Math.atan2(dy, dx) + Math.PI / 2 + FULL_CIRCLE) % FULL_CIRCLE;
  return (
    slices.find(({ startAngle, endAngle }) => angle >= startAngle && angle < endAngle) ??
    slices.at(-1) ??
    null
  );
}

/** Maps a hovered breakdown row key to its donut slice ID, matching group/Other slices only when included. */
export const sliceIdForKey = ({ slices }: DonutGeometry, key: string | null): string | null =>
  partIdForKey(slices, key);

/** Maps an active donut/table selection to the breakdown row keys that should highlight. */
export const activeItemKeys = (
  geometry: DonutGeometry | null,
  activeId: string | null,
): ReadonlySet<string> => partKeys(geometry?.slices ?? [], activeId);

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
