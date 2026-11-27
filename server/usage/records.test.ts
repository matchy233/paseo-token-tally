import { describe, expect, it } from "vitest";

import { tokenCount, totalTokens } from "./records.js";

describe("token helpers", () => {
  it("totals every channel except reasoning, which output already holds", () => {
    expect(
      totalTokens({
        uncachedInputTokens: 1,
        cachedInputTokens: 10,
        cacheCreationTokens: 100,
        outputTokens: 1000,
        reasoningTokens: 500,
      }),
    ).toBe(1111);
  });

  it("counts only positive finite numbers, truncated", () => {
    expect([5.9, 1, 0, -3, Number.NaN, Infinity, "7", null].map(tokenCount)).toEqual([
      5, 1, 0, 0, 0, 0, 0, 0,
    ]);
  });
});
