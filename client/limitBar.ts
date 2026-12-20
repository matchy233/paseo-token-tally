// Ported from T3 Code (MIT, Copyright (c) 2026 T3 Tools Inc.): the pace mark and refill hatch of
// apps/web/src/components/usage/UsageLimits.tsx and UsageLimitsPooled.tsx, as pixel geometry and
// SVG, since React Native has neither clip-path nor CSS gradients.

const GAP_HALF = 3;
/** T3's hatch tile is 7px square. */
const STRIPE_PERIOD = 7;
/** `transparent 0 1px, color 1px 2px` at 135deg centres each stripe 1.5px along the diagonal. */
const STRIPE_OFFSET = 1.5 * Math.SQRT2;
const CANVAS_STEP = 32;

export interface PaceMark {
  /** Tick centre, in px from the bar's left edge. */
  readonly at: number;
  readonly gapStart: number;
  readonly gapEnd: number;
}

/** Below 6px there is no room for the gap and tick, so the bar draws neither. */
export function paceMark(timeLeft: number | null, width: number): PaceMark | null {
  if (timeLeft === null || width < 2 * GAP_HALF) return null;
  const at = Math.min(width - GAP_HALF, Math.max(GAP_HALF, (timeLeft / 100) * width));
  return { at, gapStart: at - GAP_HALF, gapEnd: at + GAP_HALF };
}

/** Share of the segment the hatched refill covers, measured from its right end. */
export function hatchWidthPercent(
  remaining: number,
  refillPercent: number,
  hasReset: boolean,
): number {
  return hasReset ? Math.max(0, Math.min(100 - remaining, refillPercent)) : 0;
}

/** Paseo's Icon draws a size x size square; round up so a resize rarely needs a new SVG. */
export function hatchCanvasSide(width: number, height: number): number {
  return Math.ceil(Math.max(width, height, 1) / CANVAS_STEP) * CANVAS_STEP;
}

const fixed = (value: number) => Number(value.toFixed(2)).toString();
const MAX_HATCH_CACHE = 64;
const hatchTemplateCache = new Map<string, string>();
const hatchSvgCache = new Map<string, string>();

function setBounded(cache: Map<string, string>, key: string, value: string): string {
  if (cache.size >= MAX_HATCH_CACHE) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
  cache.set(key, value);
  return value;
}

/** 1px stripes rising to the right every 7px across the top `height` px of a square canvas. */
export function hatchSvg(side: number, height: number, color: string): string {
  const key = `${side}:${height}:${color}`;
  const cached = hatchSvgCache.get(key);
  if (cached !== undefined) return cached;
  const segments: string[] = [];
  for (let c = STRIPE_OFFSET; c - height < side; c += STRIPE_PERIOD) {
    segments.push(`M${fixed(c)} 0L${fixed(c - height)} ${fixed(height)}`);
  }
  return setBounded(
    hatchSvgCache,
    key,
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${side} ${side}"><path d="${segments.join("")}" fill="none" stroke="${color}" stroke-width="1"/></svg>`,
  );
}

/**
 * Color-agnostic (`currentColor`) quantized hatch template so native `<SvgXml>` reuses a tiny
 * fixed set of cached SVG identities across all providers and bar heights.
 */
export function hatchTemplateSvg(side: number, height: number): string {
  const quantizedSide = Math.max(CANVAS_STEP, Math.ceil(side / CANVAS_STEP) * CANVAS_STEP);
  const quantizedHeight = Math.min(
    quantizedSide,
    Math.max(CANVAS_STEP, Math.ceil(Math.max(height, 1) / CANVAS_STEP) * CANVAS_STEP),
  );
  const key = `${quantizedSide}:${quantizedHeight}`;
  const cached = hatchTemplateCache.get(key);
  if (cached !== undefined) return cached;
  const segments: string[] = [];
  for (let c = STRIPE_OFFSET; c - quantizedHeight < quantizedSide; c += STRIPE_PERIOD) {
    segments.push(`M${fixed(c)} 0L${fixed(c - quantizedHeight)} ${fixed(quantizedHeight)}`);
  }
  return setBounded(
    hatchTemplateCache,
    key,
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${quantizedSide} ${quantizedSide}"><path d="${segments.join("")}" fill="none" stroke="currentColor" stroke-width="1"/></svg>`,
  );
}
