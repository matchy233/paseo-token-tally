import { describe, expect, it } from "vitest";

import { glassStyle, withAlpha } from "./glass.js";

describe("withAlpha", () => {
  it("makes hex and rgb colors see-through", () => {
    expect(withAlpha("#ffffff", 0.8)).toBe("rgba(255, 255, 255, 0.8)");
    expect(withAlpha("#0a0B0c", 0.5)).toBe("rgba(10, 11, 12, 0.5)");
    expect(withAlpha("#abc", 0.8)).toBe("rgba(170, 187, 204, 0.8)");
    expect(withAlpha("rgb(1, 2, 3)", 0.8)).toBe("rgba(1, 2, 3, 0.8)");
    expect(withAlpha("rgba(1,2,3,0.4)", 0.8)).toBe("rgba(1, 2, 3, 0.8)");
  });

  it("leaves a color it cannot read as it is", () => {
    expect(withAlpha("hsl(0 0% 100%)", 0.8)).toBe("hsl(0 0% 100%)");
    expect(withAlpha("#ffff", 0.8)).toBe("#ffff");
    expect(withAlpha("white", 0.8)).toBe("white");
  });
});

describe("glassStyle", () => {
  it("is T3's surface-glass on web: 80% of the surface over a 12px blur", () => {
    expect(glassStyle("#ffffff", true)).toEqual({
      backgroundColor: "rgba(255, 255, 255, 0.8)",
      backdropFilter: "blur(12px) saturate(1.14)",
    });
  });

  it("blurs more and saturates less on a dark surface, as T3's dark theme does", () => {
    expect(glassStyle("#101010", true)).toEqual({
      backgroundColor: "rgba(16, 16, 16, 0.8)",
      backdropFilter: "blur(16px) saturate(1.08)",
    });
    expect(glassStyle("#808080", true).backdropFilter).toBe("blur(12px) saturate(1.14)");
    expect(glassStyle("#7f7f7f", true).backdropFilter).toBe("blur(16px) saturate(1.08)");
  });

  it("stays solid where nothing behind it can be blurred", () => {
    expect(glassStyle("#ffffff", false)).toEqual({ backgroundColor: "#ffffff" });
    expect(glassStyle("white", true)).toEqual({ backgroundColor: "white" });
  });
});
