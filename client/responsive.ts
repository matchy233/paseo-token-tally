import { GAP, space } from "./scale.js";

/** Fits 4 breadcrumb items plus inline segmented controls cleanly, matching T3's header pattern. */
export const HEADER_WIDE_MIN_WIDTH = 960;
/** Below this width the header uses two clean rows (title + controls, then full-width breadcrumbs). */
export const HEADER_INLINE_MIN_WIDTH = 680;
export const MODEL_BREADCRUMB_MIN_WIDTH = 560;
export const HERO_SIDE_BY_SIDE_MIN_WIDTH = 720;
export const TOTALS_FIVE_COL_MIN_WIDTH = 640;
/** T3's `sm`, below which its own dialogs are sheets. */
export const DIALOG_OVERLAY_MIN_WIDTH = 640;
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

type Columns<Mode extends TableMode, Figure extends string> = {
  readonly mode: Mode;
} & { readonly [Column in "index" | "cue" | Figure]: number };

export type TableColumns =
  | Columns<"narrow", "figure">
  | Columns<"medium", "cost" | "tokens">
  | Columns<"wide", "cost" | "share" | "tokens">;

/** Before the first layout the width is 0, and the form factor decides. */
const reaches = (minWidth: number, width: number, compact: boolean) =>
  width > 0 ? width >= minWidth : !compact;

export function resolveHeaderMode(width: number, compact: boolean): HeaderMode {
  return reaches(HEADER_WIDE_MIN_WIDTH, width, compact) ? "wide" : "compact";
}

export function headerIsStacked(width: number, compact: boolean): boolean {
  return !reaches(HEADER_INLINE_MIN_WIDTH, width, compact);
}

export function pageIsCompact(width: number, compact: boolean): boolean {
  return compact || !reaches(TOTALS_FIVE_COL_MIN_WIDTH, width, false);
}

/** Whether the host shows the dialogs: Paseo has a sheet for them only in its compact layout. */
export function dialogIsSheet(width: number, compact: boolean): boolean {
  return compact && !reaches(DIALOG_OVERLAY_MIN_WIDTH, width, compact);
}

export function pageDensity(width: number, compact: boolean): PageDensity {
  if (pageIsCompact(width, compact)) return "compact";
  return width >= PAGE_SPACIOUS_MIN_WIDTH ? "spacious" : "wide";
}

const PAGE_PADDING = {
  compact: { paddingHorizontal: space(5), paddingTop: space(6) },
  wide: { paddingHorizontal: space(6), paddingTop: space(6) },
  spacious: { paddingHorizontal: space(8), paddingTop: space(8) },
};

export function pageLayout(width: number, compact: boolean) {
  const density = pageDensity(width, compact);
  const headerMode = resolveHeaderMode(width, compact);
  const stacked = headerIsStacked(width, compact);
  // Beside the wide controls T3's gap has no room until the page is spacious.
  const crowded = headerMode === "wide" && density !== "spacious";
  return {
    headerMode,
    stacked,
    breadcrumbGap: stacked ? GAP.related : crowded ? GAP.inline : GAP.group,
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
  const heroSideBySide = reaches(HERO_SIDE_BY_SIDE_MIN_WIDTH, width, compact);
  return {
    heroSideBySide,
    totalsColumns: reaches(TOTALS_FIVE_COL_MIN_WIDTH, width, compact) ? 5 : 2,
    shareBarFullWidth: !heroSideBySide,
    breakdownSideBySide: !compact && heroSideBySide,
    spacious: width >= OVERVIEW_SPACIOUS_MIN_WIDTH,
  };
}

const PERIOD_COLUMNS_WIDE = { firstMin: 120, cost: 104, tokens: 80, provider: 104 } as const;
const PERIOD_COLUMNS_TIGHT = { firstMin: 88, cost: 76, tokens: 64, provider: 76 } as const;
const PERIOD_TABLE_WIDE_MIN_WIDTH = 560;

export function periodColumns(width: number) {
  return reaches(PERIOD_TABLE_WIDE_MIN_WIDTH, width, false)
    ? PERIOD_COLUMNS_WIDE
    : PERIOD_COLUMNS_TIGHT;
}

const STANDARD = {
  headline: 288,
  donut: 248,
  gap: GAP.panel,
  heroGap: GAP.panel,
  totalInset: space(6),
} as const;
const ROOMY = {
  headline: 320,
  donut: 276,
  gap: GAP.spacious,
  heroGap: space(9),
  totalInset: space(6),
} as const;

export function overviewDimensions(spacious: boolean) {
  return spacious ? ROOMY : STANDARD;
}

export function tableMode(width: number, compact: boolean): TableMode {
  if (reaches(TABLE_WIDE_MIN_WIDTH, width, compact)) return "wide";
  return reaches(TABLE_MEDIUM_MIN_WIDTH, width, compact) ? "medium" : "narrow";
}

const TABLE_COLUMNS: Readonly<Record<TableMode, TableColumns>> = {
  narrow: { mode: "narrow", index: 24, figure: 84, cue: 18 },
  medium: { mode: "medium", index: 28, cost: 84, tokens: 68, cue: 20 },
  wide: { mode: "wide", index: 32, cost: 104, share: 80, tokens: 80, cue: space(6) },
};

export function tableColumns(mode: TableMode): TableColumns {
  return TABLE_COLUMNS[mode];
}

export function donutLegendBeside(width: number): boolean {
  return width >= DONUT_HORIZONTAL_MIN_WIDTH;
}
