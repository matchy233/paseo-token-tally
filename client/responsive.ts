import { GAP, space } from "./scale.js";

/** Fits 4 breadcrumb items plus inline segmented controls cleanly, matching T3's header pattern. */
export const HEADER_WIDE_MIN_WIDTH = 960;
/** Below this width the header uses two clean rows (title + controls, then full-width breadcrumbs). */
export const HEADER_INLINE_MIN_WIDTH = 680;
export const MODEL_BREADCRUMB_MIN_WIDTH = 560;
export const HERO_SIDE_BY_SIDE_MIN_WIDTH = 720;
export const TOTALS_FIVE_COL_MIN_WIDTH = 640;
export const PAGE_SPACIOUS_MIN_WIDTH = 1200;
export const OVERVIEW_SPACIOUS_MIN_WIDTH = 1120;
export const PAGE_MAX_WIDTH = 1360;
export const TABLE_WIDE_MIN_WIDTH = 600;
export const TABLE_MEDIUM_MIN_WIDTH = 440;
export const DONUT_HORIZONTAL_MIN_WIDTH = 400;

export type HeaderMode = "compact" | "wide";
export type PageDensity = "compact" | "wide" | "spacious";
export type TableMode = "narrow" | "medium" | "wide";

export interface OverviewLayout {
  readonly heroSideBySide: boolean;
  readonly totalsColumns: 2 | 5;
  readonly shareBarFullWidth: boolean;
  readonly breakdownSideBySide: boolean;
  readonly spacious: boolean;
}

export type TableColumns =
  | {
      readonly mode: "narrow";
      readonly index: number;
      readonly figure: number;
      readonly cue: number;
    }
  | {
      readonly mode: "medium";
      readonly index: number;
      readonly cost: number;
      readonly tokens: number;
      readonly cue: number;
    }
  | {
      readonly mode: "wide";
      readonly index: number;
      readonly cost: number;
      readonly share: number;
      readonly tokens: number;
      readonly cue: number;
    };

export function resolveHeaderMode(width: number, compact: boolean): HeaderMode {
  if (width <= 0) return compact ? "compact" : "wide";
  return width >= HEADER_WIDE_MIN_WIDTH ? "wide" : "compact";
}

export function headerIsStacked(width: number, compact: boolean): boolean {
  if (width <= 0) return compact;
  return width < HEADER_INLINE_MIN_WIDTH;
}

export function pageIsCompact(width: number, compact: boolean): boolean {
  if (compact) return true;
  return width > 0 && width < TOTALS_FIVE_COL_MIN_WIDTH;
}

export function pageDensity(width: number, compact: boolean): PageDensity {
  if (pageIsCompact(width, compact)) return "compact";
  return width >= PAGE_SPACIOUS_MIN_WIDTH ? "spacious" : "wide";
}

const PAGE_PADDING: Record<PageDensity, { readonly paddingHorizontal: number; readonly paddingTop: number }> = {
  compact: { paddingHorizontal: space(4), paddingTop: space(5) },
  wide: { paddingHorizontal: space(6), paddingTop: space(7) },
  spacious: { paddingHorizontal: space(8), paddingTop: space(8) },
};

export function pageLayout(width: number, compact: boolean) {
  const density = pageDensity(width, compact);
  return {
    headerMode: resolveHeaderMode(width, compact),
    stacked: headerIsStacked(width, compact),
    compactPage: density === "compact",
    padding: PAGE_PADDING[density],
  };
}

/**
 * When there is no multi-machine filter bar, keep the model menu inside the breadcrumb at every
 * width; narrow screens give the breadcrumb its own full-width row so it never wraps or orphans.
 */
export function modelFilterInBreadcrumb(
  _width: number,
  _compact: boolean,
  hasMachines: boolean,
): boolean {
  return !hasMachines;
}

export function overviewLayout(width: number, compact: boolean): OverviewLayout {
  const heroSideBySide = width > 0 ? width >= HERO_SIDE_BY_SIDE_MIN_WIDTH : !compact;
  const fiveColumns = width > 0 ? width >= TOTALS_FIVE_COL_MIN_WIDTH : !compact;
  return {
    heroSideBySide,
    totalsColumns: fiveColumns ? 5 : 2,
    shareBarFullWidth: !heroSideBySide,
    breakdownSideBySide: !compact && heroSideBySide,
    spacious: width >= OVERVIEW_SPACIOUS_MIN_WIDTH,
  };
}

const PERIOD_COLUMNS_WIDE = { firstMin: 120, cost: 104, tokens: 80, provider: 104 } as const;
const PERIOD_COLUMNS_TIGHT = { firstMin: 88, cost: 76, tokens: 64, provider: 76 } as const;
const PERIOD_TABLE_WIDE_MIN_WIDTH = 560;

export function periodColumns(width: number) {
  return width > 0 && width < PERIOD_TABLE_WIDE_MIN_WIDTH ? PERIOD_COLUMNS_TIGHT : PERIOD_COLUMNS_WIDE;
}

const standard = { headline: 288, donut: 248, gap: GAP.panel, heroGap: GAP.panel, totalInset: space(4) } as const;
const roomy = { headline: 320, donut: 276, gap: GAP.spacious, heroGap: space(9), totalInset: space(6) } as const;

export function overviewDimensions(spacious: boolean) {
  return spacious ? roomy : standard;
}

export function tableMode(width: number, compact: boolean): TableMode {
  if (width <= 0) return compact ? "narrow" : "wide";
  if (width >= TABLE_WIDE_MIN_WIDTH) return "wide";
  if (width >= TABLE_MEDIUM_MIN_WIDTH) return "medium";
  return "narrow";
}

const NARROW_TABLE_COLUMNS: TableColumns = { mode: "narrow", index: 24, figure: 84, cue: 18 };
const MEDIUM_TABLE_COLUMNS: TableColumns = {
  mode: "medium",
  index: 28,
  cost: 84,
  tokens: 68,
  cue: 20,
};
const WIDE_TABLE_COLUMNS: TableColumns = {
  mode: "wide",
  index: 32,
  cost: 104,
  share: 80,
  tokens: 80,
  cue: space(6),
};

export function tableColumns(mode: TableMode): TableColumns {
  if (mode === "narrow") return NARROW_TABLE_COLUMNS;
  if (mode === "medium") return MEDIUM_TABLE_COLUMNS;
  return WIDE_TABLE_COLUMNS;
}

export function donutLegendBeside(width: number): boolean {
  return width >= DONUT_HORIZONTAL_MIN_WIDTH;
}
