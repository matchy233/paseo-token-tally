import { space } from "./scale.js";

/** Fits 4 breadcrumb items plus inline segmented controls cleanly, matching T3's header pattern. */
export const HEADER_WIDE_MIN_WIDTH = 960;
export const MODEL_BREADCRUMB_MIN_WIDTH = 560;
export const HERO_SIDE_BY_SIDE_MIN_WIDTH = 720;
export const TOTALS_FIVE_COL_MIN_WIDTH = 640;
export const PAGE_SPACIOUS_MIN_WIDTH = 1200;
export const OVERVIEW_SPACIOUS_MIN_WIDTH = 1120;
export const PAGE_MAX_WIDTH = 1360;
export const TABLE_WIDE_MIN_WIDTH = 600;
export const TABLE_MEDIUM_MIN_WIDTH = 440;
/** Enough width for the donut and a legend that shows full model names side by side. */
export const DONUT_HORIZONTAL_MIN_WIDTH = 520;
/** Donut column plus gap plus a readable table before the donut row goes beside the table. */
export const DONUT_ROW_SIDE_BY_SIDE_MIN_WIDTH = 860;
export const DONUT_COLUMN_WIDTH = 520;
export const SPACIOUS_DONUT_COLUMN_WIDTH = 540;
export const CHART_COLUMN_WIDTH = 248;
export const SPACIOUS_CHART_COLUMN_WIDTH = 276;
/** Keeps the provider/harness list beside the chart from stretching the hero with blank space. */
export const PROVIDER_LIST_MAX_HEIGHT = 224;
/** Caps the side-by-side breakdown table so it does not leave blank space under its chart. */
export const BREAKDOWN_ROWS_MAX_HEIGHT = 224;
/** Room for an overlay scrollbar so it never sits on top of right-aligned text. */
export const LIST_SCROLLBAR_GUTTER = 20;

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

export function pageIsCompact(width: number, compact: boolean): boolean {
  if (compact) return true;
  return width > 0 && width < TOTALS_FIVE_COL_MIN_WIDTH;
}

export function pageDensity(width: number, compact: boolean): PageDensity {
  if (pageIsCompact(width, compact)) return "compact";
  return width >= PAGE_SPACIOUS_MIN_WIDTH ? "spacious" : "wide";
}

/**
 * When there is no multi-machine filter bar, place the model menu inline in the breadcrumb once
 * there is room for 4 breadcrumb items; on narrow widths keep it on the secondary filter row.
 */
export function modelFilterInBreadcrumb(
  width: number,
  compact: boolean,
  hasMachines: boolean,
): boolean {
  if (hasMachines) return false;
  if (width <= 0) return !compact;
  return width >= MODEL_BREADCRUMB_MIN_WIDTH;
}

export function overviewLayout(width: number, compact: boolean): OverviewLayout {
  if (width <= 0) {
    return {
      heroSideBySide: !compact,
      totalsColumns: compact ? 2 : 5,
      shareBarFullWidth: compact,
      breakdownSideBySide: !compact,
      spacious: false,
    };
  }
  const heroSideBySide = width >= HERO_SIDE_BY_SIDE_MIN_WIDTH;
  return {
    heroSideBySide,
    totalsColumns: width >= TOTALS_FIVE_COL_MIN_WIDTH ? 5 : 2,
    shareBarFullWidth: !heroSideBySide,
    breakdownSideBySide: !compact && heroSideBySide,
    spacious: width >= OVERVIEW_SPACIOUS_MIN_WIDTH,
  };
}

export function tableMode(width: number, compact: boolean): TableMode {
  if (width <= 0) return compact ? "narrow" : "wide";
  if (width >= TABLE_WIDE_MIN_WIDTH) return "wide";
  if (width >= TABLE_MEDIUM_MIN_WIDTH) return "medium";
  return "narrow";
}

export function tableColumns(mode: TableMode): TableColumns {
  if (mode === "narrow") {
    return { mode: "narrow", index: 24, figure: 84, cue: 18 };
  }
  if (mode === "medium") {
    return { mode: "medium", index: 28, cost: 84, tokens: 68, cue: 20 };
  }
  return { mode: "wide", index: 32, cost: 104, share: 80, tokens: 80, cue: space(6) };
}

export function donutLegendBeside(width: number): boolean {
  return width >= DONUT_HORIZONTAL_MIN_WIDTH;
}
