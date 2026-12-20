import { describe, expect, it } from "vitest";
import type { UsageProvider } from "./usage.js";
import { canonicalModel, canonicalStoredModel } from "./modelNames.js";

const cases: readonly (readonly [UsageProvider, string, string])[] = [
  // Provider and reseller namespaces collapse to the model itself.
  ["omp", "mistral-vibe/zai-glm-5-3", "glm-5.3"],
  ["omp", "mistral-studio/zai-glm-5-3", "glm-5.3"],
  ["omp", "magpie/auto/zai-glm-5-3", "glm-5.3"],
  ["omp", "inferhub/glm-5.3", "glm-5.3"],
  ["opencode", "accounts/fireworks/routers/kimi-k2p5-turbo", "kimi-k2p5-turbo"],
  // Version punctuation, snapshot dates, effort and billing suffixes describe one model.
  ["omp", "mistral-vibe/deepseek-v4-1-flash-1017", "deepseek-v4.1-flash"],
  ["opencode", "deepseek-v4.1-flash-free", "deepseek-v4.1-flash"],
  ["omp", "refuseless/deepseek-v4.1-flash-fast", "deepseek-v4.1-flash"],
  ["antigravity", "gemini-3.8-flash-n", "gemini-3.8-flash"],
  ["antigravity", "gemini-3.8-flash-high", "gemini-3.8-flash"],
  ["antigravity", "gemini-3.8-flash-tiered", "gemini-3.8-flash"],
  ["antigravity", "gemini-4-hydrogen-tiered-high", "gemini-4-hydrogen"],
  ["antigravity", "gemini-4-hydrogen-orchestrator", "gemini-4-hydrogen"],
  ["antigravity", "claude-opus-4-6-thinking", "claude-opus-4-6"],
  ["opencode", "gemini-3.1-pro-preview-customtools", "gemini-3.1-pro"],
  ["cursor", "cursor-grok-4.6-medium", "grok-4.6"],
  ["claude", "claude-opus-5-5", "claude-opus-5-5"],
  ["claude", "claude-sonnet-4-5-20250929", "claude-sonnet-4-5"],
  // Fine-tunes, tiers and gateway labels keep their identity.
  ["omp", "heimdallm/deepseek/deepseek-v4.1-flash-1017-uncensored", "deepseek-v4.1-flash-uncensored"],
  ["opencode", "deepseek-v4.1-flash-abliterated", "deepseek-v4.1-flash-abliterated"],
  ["codex", "gpt-5.4-mini", "gpt-5.4-mini"],
  ["antigravity", "gemini-4-helium", "gemini-4-helium"],
  ["opencode", "openrouter/free", "openrouter/free"],
  ["pi", "Tools/summaries", "tools/summaries"],
];

describe("canonicalModel", () => {
  it.each(cases)("maps %s %s to %s", (provider, input, expected) => {
    expect(canonicalModel(provider, input)).toBe(expected);
    expect(canonicalModel(provider, expected)).toBe(expected);
  });

  it("leaves an empty model empty", () => {
    expect(canonicalModel("claude", "  ")).toBe("");
  });
});

describe("canonicalStoredModel", () => {
  it("canonicalizes model values saved before canonical grouping", () => {
    expect(canonicalStoredModel("mistral-vibe/zai-glm-5-3")).toBe("glm-5.3");
    expect(canonicalStoredModel("cursor-grok-4.6-medium")).toBe("grok-4.6");
    expect(canonicalStoredModel("gemini-3.8-flash-n")).toBe("gemini-3.8-flash");
    expect(canonicalStoredModel("glm-5.3")).toBe("glm-5.3");
  });
});
