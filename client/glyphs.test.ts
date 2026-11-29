import { findSvgIconProblem } from "@getpaseo/plugin";
import { describe, expect, it } from "vitest";
import {
  ANTIGRAVITY_GLYPH_SVG,
  CLAUDE_GLYPH_SVG,
  OPENAI_GLYPH_SVG,
  PI_GLYPH_SVG,
} from "./glyphs.js";

describe("provider glyphs", () => {
  it("pass Paseo's inline SVG rules", () => {
    expect(findSvgIconProblem(CLAUDE_GLYPH_SVG)).toBeNull();
    expect(findSvgIconProblem(OPENAI_GLYPH_SVG)).toBeNull();
    expect(findSvgIconProblem(ANTIGRAVITY_GLYPH_SVG)).toBeNull();
    expect(findSvgIconProblem(PI_GLYPH_SVG)).toBeNull();
  });

  it("draws the Antigravity mark as a vector, since Image data URIs show nothing in Paseo", () => {
    expect(ANTIGRAVITY_GLYPH_SVG).toContain("<radialGradient");
    expect(ANTIGRAVITY_GLYPH_SVG).not.toContain("data:");
  });
});
