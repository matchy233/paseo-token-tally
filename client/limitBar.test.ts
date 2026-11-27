import { findSvgIconProblem } from "@getpaseo/plugin";
import { describe, expect, it } from "vitest";
import { hatchCanvasSide, hatchSvg, hatchWidthPercent, paceMark } from "./limitBar.js";

describe("paceMark", () => {
  it("puts the tick at the even-pace share with a 6px gap around it", () => {
    expect(paceMark(40, 200)).toEqual({ at: 80, gapStart: 77, gapEnd: 83 });
  });

  it("keeps the tick 3px inside both ends", () => {
    expect(paceMark(0, 200)?.at).toBe(3);
    expect(paceMark(100, 200)?.at).toBe(197);
  });

  it("draws nothing without a clock or below 6px", () => {
    expect(paceMark(null, 200)).toBeNull();
    expect(paceMark(50, 5)).toBeNull();
    expect(paceMark(50, 6)).not.toBeNull();
  });
});

describe("hatchWidthPercent", () => {
  it("covers the refill inside the spent part", () => {
    expect(hatchWidthPercent(31, 69, true)).toBe(69);
    expect(hatchWidthPercent(90, 35, true)).toBe(10);
  });

  it("is empty when full, without a reset or without a refill", () => {
    expect(hatchWidthPercent(100, 0, true)).toBe(0);
    expect(hatchWidthPercent(40, 60, false)).toBe(0);
    expect(hatchWidthPercent(40, 0, true)).toBe(0);
  });
});

describe("hatchSvg", () => {
  it("is an SVG Paseo's Icon accepts", () => {
    expect(findSvgIconProblem(hatchSvg(1024, 32, "#d97757"))).toBeNull();
  });

  it("draws 1px stripes rising to the right, 7px apart, on a square canvas", () => {
    const svg = hatchSvg(14, 7, "#123456");
    expect(svg).toContain('viewBox="0 0 14 14"');
    expect(svg).toContain('stroke="#123456"');
    expect(svg).toContain('stroke-width="1"');
    expect(svg.match(/M/g)).toHaveLength(3);
    expect(svg).toContain("M2.12 0L-4.88 7");
    expect(svg).toContain("M9.12 0L2.12 7");
    expect(svg).toContain("M16.12 0L9.12 7");
  });

  it("stays well under the icon size limit at wide widths", () => {
    expect(hatchSvg(2048, 32, "#d97757").length).toBeLessThan(16_000);
  });
});

describe("hatchCanvasSide", () => {
  it("rounds widths up to 32px steps so few distinct SVGs are drawn", () => {
    expect(hatchCanvasSide(1, 32)).toBe(32);
    expect(hatchCanvasSide(33, 32)).toBe(64);
    expect(hatchCanvasSide(640, 32)).toBe(640);
    expect(hatchCanvasSide(10, 20)).toBe(32);
    expect(hatchCanvasSide(0, 0)).toBe(32);
  });
});
