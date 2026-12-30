export const PAGE_SIZES = [5, 10, 20, 50, "all"] as const;
export type PageSize = (typeof PAGE_SIZES)[number];

export const DEFAULT_PAGE_SIZE = 10;

const MONTH_PAGE_SIZES: readonly PageSize[] = [5, 10, "all"];

export const shouldShowPager = (total: number) => total > PAGE_SIZES[0];

/** The page sizes for a table of periods; null when all of them are always shown. */
export function periodPageSizes(periodCount: number): readonly PageSize[] | null {
  if (periodCount <= 24) return null;
  return periodCount <= 31 ? MONTH_PAGE_SIZES : PAGE_SIZES;
}

export function resolvePageSize(pageSize: PageSize, options: readonly PageSize[] | null): PageSize {
  return options?.includes(pageSize) ? pageSize : "all";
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
  const size = pageSize === "all" ? Math.max(1, total) : pageSize;
  const pageCount = Math.max(1, Math.ceil(total / size));
  const shown = Number.isFinite(page) ? Math.max(1, Math.min(Math.floor(page), pageCount)) : 1;
  const offset = (shown - 1) * size;
  const slice = pageCount === 1 ? rows : rows.slice(offset, offset + size);
  return {
    rows: slice,
    page: shown,
    pageCount,
    total,
    start: total === 0 ? 0 : offset + 1,
    end: offset + slice.length,
  };
}
