import { describe, expect, it } from "vitest";
import {
  DONUT_HORIZONTAL_MIN_WIDTH,
  donutLegendBeside,
  HEADER_WIDE_MIN_WIDTH,
  HERO_SIDE_BY_SIDE_MIN_WIDTH,
  MODEL_BREADCRUMB_MIN_WIDTH,
  modelFilterInBreadcrumb,
  OVERVIEW_SPACIOUS_MIN_WIDTH,
  overviewLayout,
  PAGE_SPACIOUS_MIN_WIDTH,
  pageDensity,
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

  it("switches between compact dropdowns and wide inline controls at HEADER_WIDE_MIN_WIDTH", () => {
    expect(resolveHeaderMode(1, false)).toBe("compact");
    expect(resolveHeaderMode(HEADER_WIDE_MIN_WIDTH - 1, false)).toBe("compact");
    expect(resolveHeaderMode(HEADER_WIDE_MIN_WIDTH, false)).toBe("wide");
    expect(resolveHeaderMode(HEADER_WIDE_MIN_WIDTH, true)).toBe("wide");
  });
});

describe("pageIsCompact and pageDensity", () => {
  it("respects layout.compact before measurement and container width afterward", () => {
    expect(pageIsCompact(0, true)).toBe(true);
    expect(pageIsCompact(0, false)).toBe(false);
    expect(pageIsCompact(1, false)).toBe(true);
    expect(pageIsCompact(639, false)).toBe(true);
    expect(pageIsCompact(640, false)).toBe(false);
    expect(pageIsCompact(720, true)).toBe(true);
  });

  it("returns compact, wide, and spacious page densities", () => {
    expect(pageDensity(0, true)).toBe("compact");
    expect(pageDensity(0, false)).toBe("wide");
    expect(pageDensity(639, false)).toBe("compact");
    expect(pageDensity(PAGE_SPACIOUS_MIN_WIDTH - 1, false)).toBe("wide");
    expect(pageDensity(PAGE_SPACIOUS_MIN_WIDTH, false)).toBe("spacious");
    expect(pageDensity(PAGE_SPACIOUS_MIN_WIDTH, true)).toBe("compact");
  });
});

describe("modelFilterInBreadcrumb", () => {
  it("places models in the breadcrumb when there is no machine filter and width permits", () => {
    expect(modelFilterInBreadcrumb(0, false, false)).toBe(true);
    expect(modelFilterInBreadcrumb(0, true, false)).toBe(false);
    expect(modelFilterInBreadcrumb(1, false, false)).toBe(false);
    expect(modelFilterInBreadcrumb(MODEL_BREADCRUMB_MIN_WIDTH - 1, false, false)).toBe(false);
    expect(modelFilterInBreadcrumb(MODEL_BREADCRUMB_MIN_WIDTH, false, false)).toBe(true);
    expect(modelFilterInBreadcrumb(1200, false, true)).toBe(false);
  });
});

describe("overviewLayout", () => {
  it("uses compact defaults before layout measurement", () => {
    expect(overviewLayout(0, true)).toEqual({
      heroSideBySide: false,
      totalsColumns: 2,
      shareBarFullWidth: true,
      breakdownSideBySide: false,
      spacious: false,
    });
    expect(overviewLayout(0, false)).toEqual({
      heroSideBySide: true,
      totalsColumns: 5,
      shareBarFullWidth: false,
      breakdownSideBySide: true,
      spacious: false,
    });
  });

  it("stacks hero, wraps totals to 2 columns, and expands share bar on narrow panes even when compact is false", () => {
    expect(overviewLayout(1, false).heroSideBySide).toBe(false);
    expect(overviewLayout(420, false)).toEqual({
      heroSideBySide: false,
      totalsColumns: 2,
      shareBarFullWidth: true,
      breakdownSideBySide: false,
      spacious: false,
    });
  });

  it("allows 5-column totals at 640px while keeping hero and share bar stacked until 720px", () => {
    expect(overviewLayout(TOTALS_FIVE_COL_MIN_WIDTH - 1, false).totalsColumns).toBe(2);
    expect(overviewLayout(TOTALS_FIVE_COL_MIN_WIDTH, false)).toEqual({
      heroSideBySide: false,
      totalsColumns: 5,
      shareBarFullWidth: true,
      breakdownSideBySide: false,
      spacious: false,
    });
  });

  it("switches hero, share bar, and breakdown side-by-side at 720px and spacious at 1120px", () => {
    expect(overviewLayout(HERO_SIDE_BY_SIDE_MIN_WIDTH, false)).toEqual({
      heroSideBySide: true,
      totalsColumns: 5,
      shareBarFullWidth: false,
      breakdownSideBySide: true,
      spacious: false,
    });
    expect(overviewLayout(OVERVIEW_SPACIOUS_MIN_WIDTH - 1, false).spacious).toBe(false);
    expect(overviewLayout(OVERVIEW_SPACIOUS_MIN_WIDTH, false).spacious).toBe(true);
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

describe("donutLegendBeside", () => {
  it("places the legend beside the donut once the chart is wide enough to show full names", () => {
    expect(donutLegendBeside(0)).toBe(false);
    expect(donutLegendBeside(276)).toBe(false);
    expect(donutLegendBeside(DONUT_HORIZONTAL_MIN_WIDTH - 1)).toBe(false);
    expect(donutLegendBeside(DONUT_HORIZONTAL_MIN_WIDTH)).toBe(true);
    expect(donutLegendBeside(640)).toBe(true);
  });
});
