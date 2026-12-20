import * as NodeFS from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { describe, expect, it } from "vitest";
import { cacheSavingsUsd, lookupRate, parseRateTable, priceUsage } from "./pricing.js";
import { createRatesLoader } from "./rates.js";
import type { UsageSpeed } from "./records.js";

const rate = (input: number, cacheRead?: number) => ({
  input_cost_per_token: input,
  output_cost_per_token: input * 5,
  ...(cacheRead === undefined ? {} : { cache_read_input_token_cost: cacheRead }),
});

const totals = {
  uncachedInputTokens: 1_000_000,
  cachedInputTokens: 1_000_000,
  cacheCreationTokens: 1_000_000,
  outputTokens: 1_000_000,
  reasoningTokens: 500_000,
};

const record = (
  model: string,
  reportedCostUsd: number | null = null,
  speed: UsageSpeed = "standard",
) => ({ model, totals, reportedCostUsd, speed });

describe("usage pricing & rates", () => {
  it("prices fast, priority, ultrafast, and long-context tiers with category split and speed premium", () => {
    const table = parseRateTable({
      "claude-opus-5-5": {
        ...rate(4e-6, 4e-7),
        cache_creation_input_token_cost: 5e-6,
        provider_specific_entry: { fast: 2 },
      },
      "gpt-6-astra": {
        ...rate(1e-5, 1e-6),
        input_cost_per_token_priority: 2e-5,
        output_cost_per_token_priority: 1e-4,
        cache_read_input_token_cost_priority: 2e-6,
        input_cost_per_token_ultrafast: 6e-5,
        output_cost_per_token_ultrafast: 3e-4,
      },
      "long-model": {
        ...rate(2e-6, 2e-7),
        input_cost_per_token_above_200k_tokens: 4e-6,
        output_cost_per_token_above_200k_tokens: 2e-5,
      },
    });

    expect(priceUsage(table, record("claude-opus-5-5", null, "fast"))).toEqual({
      costUsd: expect.closeTo(58.8),
      costSource: "modelPriced",
      categoryCostUsd: {
        input: expect.closeTo(8),
        cacheRead: expect.closeTo(0.8),
        cacheWrite: expect.closeTo(10),
        output: expect.closeTo(40),
      },
      speedPremiumUsd: expect.closeTo(29.4),
    });
    expect(priceUsage(table, record("unknown-model", 12, "fast"))).toMatchObject({
      costUsd: 12,
      costSource: "providerReported",
      categoryCostUsd: null,
      speedPremiumUsd: 0,
    });

    const std = priceUsage(table, record("gpt-6-astra", null, "standard")).costUsd;
    expect(priceUsage(table, record("gpt-6-astra", null, "fast")).costUsd).toBeCloseTo(2 * std);
    expect(priceUsage(table, record("gpt-6-astra", null, "ultrafast")).costUsd).toBeCloseTo(
      6 * std,
    );

    expect(priceUsage(table, record("long-model")).costUsd).toBeGreaterThan(
      priceUsage(table, {
        ...record("long-model"),
        totals: { ...totals, uncachedInputTokens: 100_000, cachedInputTokens: 0, cacheCreationTokens: 0 },
      }).costUsd,
    );
  });

  it("prefers first-party rates over resellers and leaves conflicting makers unpriced", () => {
    for (const maker of ["anthropic", "minimax", "moonshot", "zai"]) {
      const table = parseRateTable({
        [`openrouter/${maker}-model`]: rate(9e-6),
        [`${maker}/${maker}-model`]: rate(1e-6),
      });
      expect(lookupRate(table, `${maker}-model`)?.inputCostPerToken).toBe(1e-6);
    }

    const ambiguous = parseRateTable({
      "openai/shared-model": rate(1),
      "xai/shared-model": rate(3),
    });
    expect(lookupRate(ambiguous, "shared-model")).toBeNull();
  });

  it("resolves alias_of chains and ignores loops or missing targets", () => {
    const table = parseRateTable({
      "openai/model": rate(2e-6, 2e-7),
      "openai/model-latest": { alias_of: "model" },
      "chained-alias": { alias_of: "openai/model-latest" },
      "loop-a": { alias_of: "loop-b" },
      "loop-b": { alias_of: "loop-a" },
      dangling: { alias_of: "nowhere" },
    });

    expect(lookupRate(table, "chained-alias")).toEqual(lookupRate(table, "openai/model"));
    expect(lookupRate(table, "loop-a")).toBeNull();
    expect(lookupRate(table, "dangling")).toBeNull();
  });

  it("ignores negative reported costs and falls back to the rate table or unpriced", () => {
    const table = parseRateTable({ "example-model": rate(1e-6, 0.1e-6) });
    expect(priceUsage(table, record("example-model", -5))).toMatchObject({
      costUsd: expect.closeTo(7.1),
      costSource: "modelPriced",
    });
    expect(priceUsage(parseRateTable({}), record("example-model", -5))).toMatchObject({
      costUsd: 0,
      costSource: "unpriced",
    });
  });

  it("bills unpublished cache reads at input rate while keeping cache savings unknown", () => {
    const table = parseRateTable({
      "example-model": {
        ...rate(1e-6),
        input_cost_per_token_priority: 2e-6,
        output_cost_per_token_priority: 1e-5,
      },
    });
    expect(lookupRate(table, "example-model")?.cacheReadCostPerToken).toBeNull();
    expect(lookupRate(table, "example-model")?.fast?.cacheReadCostPerToken).toBeNull();
    expect(priceUsage(table, record("example-model"))).toMatchObject({
      costUsd: expect.closeTo(8),
      categoryCostUsd: { cacheRead: expect.closeTo(1) },
    });
    expect(cacheSavingsUsd(table, record("example-model"))).toBeNull();
  });

  it("persists fetched rates and falls back to saved rates when offline", async () => {
    const dir = await NodeFS.mkdtemp(NodePath.join(NodeOS.tmpdir(), "usage-rates-"));
    try {
      const cachePath = NodePath.join(dir, "rates.json");
      const doc = { "claude-opus-5-5": rate(5e-6) };
      const online = createRatesLoader({ cachePath, fetchJson: async () => doc, now: () => 1_000 });
      await online.ensure();
      expect(online.info().status).toBe("fresh");
      expect(lookupRate(online.table(), "claude-opus-5-5")?.inputCostPerToken).toBe(5e-6);

      const offline = createRatesLoader({
        cachePath,
        fetchJson: async () => {
          throw new Error("offline");
        },
        now: () => 1e12,
      });
      await offline.ensure();
      expect(offline.info().status).toBe("cached");
      expect(lookupRate(offline.table(), "claude-opus-5-5")?.inputCostPerToken).toBe(5e-6);
    } finally {
      await NodeFS.rm(dir, { recursive: true, force: true });
    }
  });
});
