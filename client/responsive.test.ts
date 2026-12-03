import { describe, expect, it } from "vitest";
import {
  HEADER_WIDE_MIN_WIDTH,
  HERO_SIDE_BY_SIDE_MIN_WIDTH,
  overviewLayout,
  pageIsCompact,
  resolveHeaderMode,
  TABLE_MEDIUM_MIN_WIDTH,
  TABLE_WIDE_MIN_WIDTH,
  tableColumns,
  tableMode,
  TOTALS_FIVE_COL_MIN_WIDTH,
} from "./responsive.js";

describe("resolveHeaderMode", () => {
  it("falls back to compact flag before first layout measurement", () => {
    expect(resolveHeaderMode(0, false)).toBe("wide");
    expect(resolveHeaderMode(0, true)).toBe("compact");
  });

  it("switches between compact dropdowns and wide inline controls at 896px", () => {
    expect(resolveHeaderMode(1, false)).toBe("compact");
    expect(resolveHeaderMode(HEADER_WIDE_MIN_WIDTH - 1, false)).toBe("compact");
    expect(resolveHeaderMode(HEADER_WIDE_MIN_WIDTH, false)).toBe("wide");
    expect(resolveHeaderMode(HEADER_WIDE_MIN_WIDTH, true)).toBe("wide");
  });
});

describe("pageIsCompact", () => {
  it("respects layout.compact before measurement and container width afterward", () => {
    expect(pageIsCompact(0, true)).toBe(true);
    expect(pageIsCompact(0, false)).toBe(false);
    expect(pageIsCompact(1, false)).toBe(true);
    expect(pageIsCompact(639, false)).toBe(true);
    expect(pageIsCompact(640, false)).toBe(false);
    expect(pageIsCompact(720, true)).toBe(true);
  });
});

describe("overviewLayout", () => {
  it("uses compact defaults before layout measurement", () => {
    expect(overviewLayout(0, true)).toEqual({
      heroSideBySide: false,
      totalsColumns: 2,
      shareBarFullWidth: true,
      breakdownSideBySide: false,
    });
    expect(overviewLayout(0, false)).toEqual({
      heroSideBySide: true,
      totalsColumns: 5,
      shareBarFullWidth: false,
      breakdownSideBySide: true,
    });
  });

  it("stacks hero, wraps totals to 2 columns, and expands share bar on narrow panes even when compact is false", () => {
    expect(overviewLayout(1, false).heroSideBySide).toBe(false);
    expect(overviewLayout(420, false)).toEqual({
      heroSideBySide: false,
      totalsColumns: 2,
      shareBarFullWidth: true,
      breakdownSideBySide: false,
    });
  });

  it("allows 5-column totals at 640px while keeping hero and share bar stacked until 720px", () => {
    expect(overviewLayout(TOTALS_FIVE_COL_MIN_WIDTH - 1, false).totalsColumns).toBe(2);
    expect(overviewLayout(TOTALS_FIVE_COL_MIN_WIDTH, false)).toEqual({
      heroSideBySide: false,
      totalsColumns: 5,
      shareBarFullWidth: true,
      breakdownSideBySide: false,
    });
  });

  it("switches hero, share bar, and breakdown side-by-side at 720px", () => {
    expect(overviewLayout(HERO_SIDE_BY_SIDE_MIN_WIDTH, false)).toEqual({
      heroSideBySide: true,
      totalsColumns: 5,
      shareBarFullWidth: false,
      breakdownSideBySide: true,
    });
  });

  it("keeps breakdown non-side-by-side when compact mobile toggle mode is active", () => {
    expect(overviewLayout(800, true).breakdownSideBySide).toBe(false);
  });
});

describe("tableMode and tableColumns", () => {
  it("selects narrow, medium, and wide tiers from container width", () => {
    expect(tableMode(0, true)).toBe("narrow");
    expect(tableMode(0, false)).toBe("wide");
    expect(tableMode(1, false)).toBe("narrow");
    expect(tableMode(TABLE_MEDIUM_MIN_WIDTH - 1, false)).toBe("narrow");
    expect(tableMode(TABLE_MEDIUM_MIN_WIDTH, false)).toBe("medium");
    expect(tableMode(TABLE_WIDE_MIN_WIDTH - 1, false)).toBe("medium");
    expect(tableMode(TABLE_WIDE_MIN_WIDTH, false)).toBe("wide");
  });

  it("returns tighter column widths for narrow and medium tiers", () => {
    const narrow = tableColumns("narrow");
    const medium = tableColumns("medium");
    const wide = tableColumns("wide");

    expect(narrow.mode).toBe("narrow");
    if (narrow.mode === "narrow") {
      expect(narrow.index + narrow.figure + narrow.cue).toBeLessThan(140);
    }
    expect(medium.mode).toBe("medium");
    expect(wide.mode).toBe("wide");
    if (medium.mode === "medium" && wide.mode === "wide") {
      expect(medium.cost).toBeLessThan(wide.cost);
      expect(wide.share).toBeGreaterThan(0);
    }
  });
});
