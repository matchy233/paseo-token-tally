import { findSvgIconProblem } from "@getpaseo/plugin";
import { describe, expect, it } from "vitest";
import { UsageProvider } from "../shared/usage.js";
import { ANTIGRAVITY_GLYPH_SVG, PROVIDER_GLYPHS } from "./glyphs.js";

describe("provider glyphs", () => {
  it.each(UsageProvider.options)("draws %s with a mark that passes Paseo's inline SVG rules", (provider) => {
    expect(findSvgIconProblem(PROVIDER_GLYPHS[provider])).toBeNull();
  });

  it("draws the Antigravity mark as a vector, since Image data URIs show nothing in Paseo", () => {
    expect(ANTIGRAVITY_GLYPH_SVG).toContain("<radialGradient");
    expect(ANTIGRAVITY_GLYPH_SVG).not.toContain("data:");
  });
});
