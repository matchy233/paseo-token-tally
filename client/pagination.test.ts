import { describe, expect, it } from "vitest";
import {
  DEFAULT_PAGE_SIZE,
  MIN_PAGE_SIZE,
  PAGE_SIZES,
  paginate,
  PERIOD_30D_PAGE_SIZES,
  periodPageSizes,
  resolvePageSize,
  shouldShowPager,
} from "./pagination.js";

const rows = Array.from({ length: 12 }, (_, index) => `row-${index + 1}`);

describe("paginate", () => {
  it("supports 5-row pagination with exact slice ranges", () => {
    expect(PAGE_SIZES).toEqual([5, 10, 20, 50, "all"]);
    expect(MIN_PAGE_SIZE).toBe(5);
    expect(DEFAULT_PAGE_SIZE).toBe(10);

    expect(paginate(rows, 1, 5)).toEqual({
      rows: ["row-1", "row-2", "row-3", "row-4", "row-5"],
      page: 1,
      pageCount: 3,
      total: 12,
      start: 1,
      end: 5,
    });
    expect(paginate(rows, 3, 5)).toEqual({
      rows: ["row-11", "row-12"],
      page: 3,
      pageCount: 3,
      total: 12,
      start: 11,
      end: 12,
    });
  });

  it("clamps invalid, negative, fractional, and out-of-range page numbers", () => {
    expect(paginate(rows, 0, 5).page).toBe(1);
    expect(paginate(rows, -4, 5).page).toBe(1);
    expect(paginate(rows, Number.NaN, 5).page).toBe(1);
    expect(paginate(rows, Number.POSITIVE_INFINITY, 5).page).toBe(1);
    expect(paginate(rows, 2.9, 5).page).toBe(2);
    expect(paginate(rows, 99, 5).page).toBe(3);
  });

  it("returns every row on page 1 when pageSize is all", () => {
    expect(paginate(rows, 3, "all")).toEqual({
      rows,
      page: 1,
      pageCount: 1,
      total: 12,
      start: 1,
      end: 12,
    });
  });

  it("returns zero bounds for empty input", () => {
    expect(paginate([], 1, 5)).toEqual({
      rows: [],
      page: 1,
      pageCount: 1,
      total: 0,
      start: 0,
      end: 0,
    });
    expect(paginate([], 2, "all")).toEqual({
      rows: [],
      page: 1,
      pageCount: 1,
      total: 0,
      start: 0,
      end: 0,
    });
  });
});

describe("shouldShowPager", () => {
  it("hides the pager at or below 5 rows and shows it above 5 rows", () => {
    expect(shouldShowPager(0)).toBe(false);
    expect(shouldShowPager(5)).toBe(false);
    expect(shouldShowPager(6)).toBe(true);
    expect(shouldShowPager(11)).toBe(true);
  });
});

describe("periodPageSizes and resolvePageSize", () => {
  it("disables pagination for 24h and 7d, restricts 30d to 5/10/All, and keeps full options for 90d", () => {
    expect(periodPageSizes("24h")).toBeNull();
    expect(periodPageSizes("7d")).toBeNull();
    expect(periodPageSizes("30d")).toEqual(PERIOD_30D_PAGE_SIZES);
    expect(PERIOD_30D_PAGE_SIZES).toEqual([5, 10, "all"]);
    expect(periodPageSizes("90d")).toEqual(PAGE_SIZES);
  });

  it("resolves unsupported or disabled page sizes cleanly to all while keeping supported choices", () => {
    expect(resolvePageSize(5, null)).toBe("all");
    expect(resolvePageSize(10, null)).toBe("all");
    expect(resolvePageSize(5, PERIOD_30D_PAGE_SIZES)).toBe(5);
    expect(resolvePageSize(10, PERIOD_30D_PAGE_SIZES)).toBe(10);
    expect(resolvePageSize(20, PERIOD_30D_PAGE_SIZES)).toBe("all");
    expect(resolvePageSize(50, PERIOD_30D_PAGE_SIZES)).toBe("all");
    expect(resolvePageSize("all", PERIOD_30D_PAGE_SIZES)).toBe("all");
    expect(resolvePageSize(20, PAGE_SIZES)).toBe(20);
  });
});
