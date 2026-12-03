import { describe, expect, it } from "vitest";
import { pressOffset } from "./pointer.js";

describe("pressOffset", () => {
  it("uses native locationX/locationY when finite", () => {
    expect(pressOffset({ nativeEvent: { locationX: 12, locationY: 34 } }, null)).toEqual({
      x: 12,
      y: 34,
    });
  });

  it("falls back to web clientX/clientY minus node bounding rect", () => {
    const node = { getBoundingClientRect: () => ({ left: 100, top: 200 }) };
    expect(
      pressOffset({ nativeEvent: { locationX: undefined, clientX: 125, clientY: 240 } }, node),
    ).toEqual({ x: 25, y: 40 });
  });

  it("returns null when coordinates or rect are missing or non-finite", () => {
    expect(pressOffset(null, null)).toBeNull();
    expect(pressOffset({ nativeEvent: {} }, null)).toBeNull();
    expect(pressOffset({ nativeEvent: { clientX: 10, clientY: 20 } }, null)).toBeNull();
    expect(
      pressOffset(
        { nativeEvent: { clientX: Number.NaN, clientY: 20 } },
        { getBoundingClientRect: () => ({ left: 0, top: 0 }) },
      ),
    ).toBeNull();
    expect(
      pressOffset(
        { nativeEvent: { clientX: 10, clientY: 20 } },
        { getBoundingClientRect: () => ({ left: Number.NaN, top: 0 }) },
      ),
    ).toBeNull();
  });
});
