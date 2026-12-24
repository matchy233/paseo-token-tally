export const PAGE_SIZES = [5, 10, 20, 50, "all"] as const;
export type PageSize = (typeof PAGE_SIZES)[number];

export const PERIOD_30D_PAGE_SIZES: readonly PageSize[] = [5, 10, "all"];

export const MIN_PAGE_SIZE = 5;
export const DEFAULT_PAGE_SIZE = 10;

export function shouldShowPager(total: number): boolean {
  return total > MIN_PAGE_SIZE;
}

/** The page sizes for a table of periods; null when all of them are always shown. */
export function periodPageSizes(periodCount: number): readonly PageSize[] | null {
  if (periodCount <= 24) return null;
  if (periodCount <= 31) return PERIOD_30D_PAGE_SIZES;
  return PAGE_SIZES;
}

export function resolvePageSize(
  pageSize: PageSize,
  options: readonly PageSize[] | null,
): PageSize {
  if (options === null) return "all";
  return options.includes(pageSize) ? pageSize : "all";
}

export interface PageSlice<Row> {
  readonly rows: readonly Row[];
  readonly page: number;
  readonly pageCount: number;
  readonly total: number;
  readonly start: number;
  readonly end: number;
}

export interface BreakdownPaging {
  readonly page: number;
  readonly pageSize: PageSize;
  readonly hidePageSize?: boolean;
  readonly onPageChange: (page: number) => void;
  readonly onPageSizeChange: (pageSize: PageSize) => void;
}

export function paginate<Row>(
  rows: readonly Row[],
  page: number,
  pageSize: PageSize,
): PageSlice<Row> {
  const total = rows.length;
  if (pageSize === "all") {
    return {
      rows,
      page: 1,
      pageCount: 1,
      total,
      start: total === 0 ? 0 : 1,
      end: total,
    };
  }
  const pageCount = Math.max(1, Math.ceil(total / pageSize));
  const normalized = Number.isFinite(page) ? Math.floor(page) : 1;
  const clamped = Math.max(1, Math.min(normalized, pageCount));
  const offset = (clamped - 1) * pageSize;
  const sliced = rows.slice(offset, offset + pageSize);
  return {
    rows: sliced,
    page: clamped,
    pageCount,
    total,
    start: total === 0 ? 0 : offset + 1,
    end: offset + sliced.length,
  };
}
