// Ported from T3 Code (MIT, Copyright (c) 2026 T3 Tools Inc.)
// Source: apps/server/src/usage/usagePricing.test.ts. T3's per-user price overrides and
// Cursor rate models are not part of this plugin, so those cases are removed.
import { describe, expect, it } from "vitest";

import type { UsageSpeed } from "./records.js";
import { cacheSavingsUsd, lookupRate, parseRateTable, priceUsage } from "./pricing.js";

const rate = (input: number, cacheRead?: number) => ({
  input_cost_per_token: input,
  output_cost_per_token: input * 5,
  ...(cacheRead === undefined ? {} : { cache_read_input_token_cost: cacheRead }),
});

describe("usage pricing", () => {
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
  ) => ({
    model,
    totals,
    reportedCostUsd,
    speed,
  });

  it("falls back to the display model when the rate model is unlisted", () => {
    const table = parseRateTable({ "example-model": rate(1e-6, 0.1e-6) });
    const unlisted = { ...record("example-model"), rateModel: "reseller/example-model" };

    expect(priceUsage(table, unlisted)).toEqual(priceUsage(table, record("example-model")));
    expect(cacheSavingsUsd(table, unlisted)).toBeCloseTo(0.9);
  });

  it("prices fast-mode requests at the model's published fast multiple", () => {
    const table = parseRateTable({
      "claude-opus-5-5": { ...rate(4e-6, 2e-7), provider_specific_entry: { fast: 2, us: 1.1 } },
      "claude-fable-5-1": { ...rate(1e-5, 2.5e-7), provider_specific_entry: { us: 1.1 } },
    });
    const cost = (model: string, speed: UsageSpeed) =>
      priceUsage(table, record(model, null, speed)).costUsd;

    expect(cost("claude-opus-5-5", "fast")).toBeCloseTo(2 * cost("claude-opus-5-5", "standard"));
    expect(cacheSavingsUsd(table, record("claude-opus-5-5", null, "fast"))).toBeCloseTo(
      2 * cacheSavingsUsd(table, record("claude-opus-5-5"))!,
    );
    expect(cost("claude-fable-5-1", "fast")).toBe(cost("claude-fable-5-1", "standard"));
  });

  it("splits cost by category and prices the speed premium", () => {
    const table = parseRateTable({
      "claude-opus-5-5": {
        ...rate(4e-6, 4e-7),
        cache_creation_input_token_cost: 5e-6,
        provider_specific_entry: { fast: 2 },
      },
    });
    const split = (input: number, cacheRead: number, cacheWrite: number, output: number) => ({
      input: expect.closeTo(input),
      cacheRead: expect.closeTo(cacheRead),
      cacheWrite: expect.closeTo(cacheWrite),
      output: expect.closeTo(output),
    });

    expect(priceUsage(table, record("claude-opus-5-5", null, "fast"))).toEqual({
      costUsd: expect.closeTo(58.8),
      costSource: "modelPriced",
      categoryCostUsd: split(8, 0.8, 10, 40),
      speedPremiumUsd: expect.closeTo(29.4),
    });
    expect(priceUsage(table, record("claude-opus-5-5", 29.4, "fast"))).toEqual({
      costUsd: 29.4,
      costSource: "providerReported",
      categoryCostUsd: split(4, 0.4, 5, 20),
      speedPremiumUsd: expect.closeTo(14.7),
    });
    expect(priceUsage(table, record("unknown-model", 29.4, "fast"))).toMatchObject({
      costUsd: 29.4,
      categoryCostUsd: null,
      speedPremiumUsd: 0,
    });
  });

  it("prices Codex priority and ultrafast requests at their published tier rates", () => {
    const table = parseRateTable({
      "gpt-6-astra": {
        ...rate(1e-5, 1e-6),
        input_cost_per_token_priority: 2e-5,
        output_cost_per_token_priority: 1e-4,
        cache_read_input_token_cost_priority: 2e-6,
        input_cost_per_token_ultrafast: 6e-5,
        output_cost_per_token_ultrafast: 3e-4,
      },
      "gpt-6-sol": rate(2e-6, 2e-7),
    });
    const cost = (model: string, speed: UsageSpeed) =>
      priceUsage(table, record(model, null, speed)).costUsd;
    const standard = cost("gpt-6-astra", "standard");

    expect(cost("gpt-6-astra", "fast")).toBeCloseTo(2 * standard);
    expect(cost("gpt-6-astra", "ultrafast")).toBeCloseTo(6 * standard);
    expect(cacheSavingsUsd(table, record("gpt-6-astra", null, "ultrafast"))).toBeCloseTo(
      6 * cacheSavingsUsd(table, record("gpt-6-astra"))!,
    );
    expect(cost("gpt-6-sol", "ultrafast")).toBe(cost("gpt-6-sol", "standard"));
  });

  it("prices a request above the model's long-context threshold at its above-tier rates", () => {
    const table = parseRateTable({
      "claude-haiku-5-5": {
        input_cost_per_token: 1e-6,
        output_cost_per_token: 5e-6,
        cache_read_input_token_cost: 1e-7,
        cache_creation_input_token_cost: 1.25e-6,
        input_cost_per_token_above_100k_tokens: 2e-6,
        output_cost_per_token_above_100k_tokens: 7.5e-6,
        cache_read_input_token_cost_above_100k_tokens: 2e-7,
        cache_creation_input_token_cost_above_100k_tokens: 2.5e-6,
      },
      "gpt-6-sol": {
        ...rate(2e-6, 2e-7),
        input_cost_per_token_priority: 4e-6,
        output_cost_per_token_priority: 2e-5,
        cache_read_input_token_cost_priority: 4e-7,
        input_cost_per_token_above_272k_tokens_priority: 8e-6,
        output_cost_per_token_above_272k_tokens_priority: 3e-5,
        cache_read_input_token_cost_above_272k_tokens_priority: 8e-7,
      },
    });
    const longRequest = (
      model: string,
      speed: UsageSpeed,
      totals: { uncached: number; cacheRead: number; cacheWrite: number; output: number },
    ) => ({
      model,
      speed,
      reportedCostUsd: null,
      totals: {
        uncachedInputTokens: totals.uncached,
        cachedInputTokens: totals.cacheRead,
        cacheCreationTokens: totals.cacheWrite,
        outputTokens: totals.output,
        reasoningTokens: 0,
      },
    });

    // The Claude prompt is input + cache read + cache write: 120K, above the 100K tier.
    expect
      .soft(
        priceUsage(
          table,
          longRequest("claude-haiku-5-5", "standard", {
            uncached: 10_000,
            cacheRead: 100_000,
            cacheWrite: 10_000,
            output: 1_000,
          }),
        ).costUsd,
      )
      .toBeCloseTo(10_000 * 2e-6 + 100_000 * 2e-7 + 10_000 * 2.5e-6 + 1_000 * 7.5e-6, 12);
    expect(
      priceUsage(
        table,
        longRequest("gpt-6-sol", "fast", {
          uncached: 20_000,
          cacheRead: 280_000,
          cacheWrite: 0,
          output: 1_000,
        }),
      ).costUsd,
    ).toBeCloseTo(20_000 * 8e-6 + 280_000 * 8e-7 + 1_000 * 3e-5, 12);
  });

  it("bills the long-context tier only above its threshold, filling missing tier fields from base", () => {
    const table = parseRateTable({
      "gpt-6-sol": {
        input_cost_per_token: 2e-6,
        output_cost_per_token: 1e-5,
        cache_read_input_token_cost: 2e-7,
        input_cost_per_token_priority: 4e-6,
        output_cost_per_token_priority: 2e-5,
        input_cost_per_token_above_272k_tokens: 4e-6,
      },
    });
    const cost = (prompt: number, speed: UsageSpeed = "standard", modelCalls?: number) =>
      priceUsage(table, {
        model: "gpt-6-sol",
        speed,
        ...(modelCalls === undefined ? {} : { modelCalls }),
        reportedCostUsd: null,
        totals: {
          uncachedInputTokens: prompt - 200_000,
          cachedInputTokens: 200_000,
          cacheCreationTokens: 0,
          outputTokens: 1_000,
          reasoningTokens: 0,
        },
      }).costUsd;

    expect(cost(272_000)).toBeCloseTo(72_000 * 2e-6 + 200_000 * 2e-7 + 1_000 * 1e-5, 12);
    // Output keeps the base rate; cache reads keep the base discount relative to input.
    expect(cost(272_001)).toBeCloseTo(72_001 * 4e-6 + 200_000 * 4e-7 + 1_000 * 1e-5, 12);
    // Without a priority long-context rate, priority requests keep the priority rate.
    expect(cost(272_001, "fast")).toBeCloseTo(72_001 * 4e-6 + 200_000 * 4e-7 + 1_000 * 2e-5, 12);
    // A turn summing several calls compares the average prompt per call to the threshold.
    expect(cost(544_000, "standard", 2)).toBeCloseTo(
      344_000 * 2e-6 + 200_000 * 2e-7 + 1_000 * 1e-5,
      12,
    );
    expect(cost(544_002, "standard", 2)).toBeCloseTo(
      344_002 * 4e-6 + 200_000 * 4e-7 + 1_000 * 1e-5,
      12,
    );
  });

  it("keeps the canonical Fable rate separate from DeepInfra in either order", () => {
    const canonical = ["claude-fable-5", rate(1e-5, 1e-6)] as const;
    const deepInfra = ["deepinfra/anthropic/claude-fable-5", rate(1e-5)] as const;

    for (const entries of [
      [canonical, deepInfra],
      [deepInfra, canonical],
    ]) {
      const table = parseRateTable(Object.fromEntries(entries));

      expect(lookupRate(table, "claude-fable-5")?.cacheReadCostPerToken).toBe(1e-6);
      expect(
        lookupRate(table, "deepinfra/anthropic/claude-fable-5")?.cacheReadCostPerToken,
      ).toBeNull();
      expect(lookupRate(table, "other/claude-fable-5")).toBeNull();
    }
  });

  it("prices a bracketed context-tier variant at the base model's rate", () => {
    const table = parseRateTable({ "claude-fable-5-1": rate(1e-5, 2.5e-7) });

    expect(lookupRate(table, "claude-fable-5-1[1m]")).toEqual(
      lookupRate(table, "claude-fable-5-1"),
    );
    expect(lookupRate(table, "anthropic/Claude-Fable-5-1[1m]")).toBeNull();
  });

  it("adds a bare alias when every qualified entry has the same rate", () => {
    const table = parseRateTable({
      "provider-a/example-model": rate(1),
      "provider-b/example-model": rate(1),
    });

    expect(lookupRate(table, "example-model")).toEqual(
      lookupRate(table, "provider-a/example-model"),
    );
  });

  it("keeps a bare alias when a reseller entry omits the fast tier", () => {
    const table = parseRateTable({
      "provider-a/example-model": {
        ...rate(1),
        input_cost_per_token_priority: 2,
        output_cost_per_token_priority: 10,
        input_cost_per_token_above_272k_tokens: 2,
        input_cost_per_token_above_272k_tokens_priority: 4,
        output_cost_per_token_above_272k_tokens_priority: 20,
      },
      "provider-b/example-model": { ...rate(1), input_cost_per_token_above_272k_tokens: 2 },
      "provider-c/example-model": rate(1),
    });

    expect(lookupRate(table, "example-model")).toEqual(
      lookupRate(table, "provider-a/example-model"),
    );
  });

  it("leaves an ambiguous bare name unpriced", () => {
    const table = parseRateTable({
      "provider-a/example-model": rate(1),
      "provider-b/example-model": rate(3),
    });

    expect(lookupRate(table, "provider-a/example-model")?.inputCostPerToken).toBe(1);
    expect(lookupRate(table, "provider-b/example-model")?.inputCostPerToken).toBe(3);
    expect(lookupRate(table, "example-model")).toBeNull();
  });

  it("prices a bare name at the model maker's rate when a reseller marks it up", () => {
    const reseller = { "kyma/gemini-4-argon": rate(5.4e-6) };
    const makers = {
      "gemini/gemini-4-argon": rate(2e-6, 1e-7),
      "vertex_ai/gemini-4-argon": rate(2e-6, 1e-7),
    };

    for (const document of [
      { ...reseller, ...makers },
      { ...makers, ...reseller },
    ]) {
      const table = parseRateTable(document);
      expect(lookupRate(table, "gemini-4-argon")).toEqual(
        lookupRate(table, "gemini/gemini-4-argon"),
      );
    }
  });

  it("prices a bare name listed only under Bedrock IDs at the base anthropic rate", () => {
    const bedrock = (input: number, output: number, cacheRead: number, cacheCreation: number) => ({
      input_cost_per_token: input,
      output_cost_per_token: output,
      cache_read_input_token_cost: cacheRead,
      cache_creation_input_token_cost: cacheCreation,
    });
    const base = bedrock(8e-6, 4e-5, 2e-7, 1e-5);
    const regional = bedrock(8.8e-6, 4.4e-5, 2.2e-7, 1.1e-5);
    const govCloud = bedrock(9.6e-6, 4.8e-5, 2.4e-7, 1.2e-5);
    const rows = [
      ["anthropic.claude-mythos-5-2", base],
      ["global.anthropic.claude-mythos-5-2", base],
      ["us.anthropic.claude-mythos-5-2", regional],
      ["eu.anthropic.claude-mythos-5-2", regional],
      ["us-gov.anthropic.claude-mythos-5-2", govCloud],
      ["bedrock/us-gov-east-1/anthropic.claude-mythos-5-2", govCloud],
      ["bedrock/us-gov-west-1/anthropic.claude-mythos-5-2", govCloud],
    ] as const;

    for (const entries of [rows, rows.toReversed()]) {
      const table = parseRateTable(Object.fromEntries(entries));
      expect(lookupRate(table, "claude-mythos-5-2")).toMatchObject({
        inputCostPerToken: 8e-6,
        outputCostPerToken: 4e-5,
        cacheReadCostPerToken: 2e-7,
        cacheCreationCostPerToken: 1e-5,
      });
    }
  });

  it("leaves a bare name unpriced when model makers' own entries disagree", () => {
    const table = parseRateTable({
      "openai/example-model": rate(1),
      "xai/example-model": rate(3),
      "kyma/example-model": rate(1),
    });

    expect(lookupRate(table, "example-model")).toBeNull();
  });
  it("prices a record with a negative reported cost from the rate table", () => {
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

  it("prices a bare name at the MiniMax, Moonshot, or Z.ai rate over a reseller's", () => {
    for (const maker of ["minimax", "moonshot", "zai"]) {
      const table = parseRateTable({
        [`openrouter/${maker}-model`]: rate(9e-6),
        [`${maker}/${maker}-model`]: rate(1e-6),
      });
      expect(lookupRate(table, `${maker}-model`)?.inputCostPerToken).toBe(1e-6);
    }
  });

  it("prices an alias_of entry at its target's rate, through chains and bare names", () => {
    const table = parseRateTable({
      "openai/example-model-latest": { alias_of: "example-model" },
      "openai/example-model": rate(2e-6, 2e-7),
      "example-model-chained": { alias_of: "openai/example-model-latest" },
      "example-model-priced": { alias_of: "openai/example-model", ...rate(5e-6) },
    });

    expect(lookupRate(table, "openai/example-model-latest")).toEqual(
      lookupRate(table, "openai/example-model"),
    );
    expect(lookupRate(table, "example-model-chained")).toEqual(
      lookupRate(table, "openai/example-model"),
    );
    expect(lookupRate(table, "example-model-priced")?.inputCostPerToken).toBe(5e-6);
  });

  it("leaves alias_of entries unpriced when they loop or name an unlisted model", () => {
    const table = parseRateTable({
      "loop-a": { alias_of: "loop-b" },
      "loop-b": { alias_of: "loop-a" },
      "self-loop": { alias_of: "self-loop" },
      dangling: { alias_of: "nowhere" },
      "not-a-name": { alias_of: 3 },
    });

    for (const model of ["loop-a", "loop-b", "self-loop", "dangling", "not-a-name"]) {
      expect(lookupRate(table, model)).toBeNull();
    }
  });

  it("bills unpublished cache reads at the input rate but leaves their savings unknown", () => {
    const table = parseRateTable({ "example-model": rate(1e-6) });

    expect(lookupRate(table, "example-model")?.cacheReadCostPerToken).toBeNull();
    expect(priceUsage(table, record("example-model"))).toMatchObject({
      costUsd: expect.closeTo(8),
      categoryCostUsd: { cacheRead: expect.closeTo(1) },
    });
    expect(cacheSavingsUsd(table, record("example-model"))).toBeNull();
    expect(cacheSavingsUsd(parseRateTable({}), record("example-model"))).toBeNull();
  });

  it("scales a published cache-read rate into fast and context tiers but not a missing one", () => {
    const table = parseRateTable({
      "example-model": {
        ...rate(1e-6),
        input_cost_per_token_priority: 2e-6,
        output_cost_per_token_priority: 1e-5,
        input_cost_per_token_above_200k_tokens: 2e-6,
      },
    });
    const rates = lookupRate(table, "example-model")!;

    expect(rates.fast?.cacheReadCostPerToken).toBeNull();
    expect(rates.contextTiers[0]?.rate.cacheReadCostPerToken).toBeNull();
  });
});
