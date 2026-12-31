import { existsSync } from "node:fs";
import * as NodeFS from "node:fs/promises";
import { join } from "node:path";
import { expect, it } from "vitest";
import { tempFolder } from "../files.fixtures.js";
import {
  cacheSavingsUsd,
  lookupRate,
  parseRateTable,
  type PricedRecord,
  priceUsage,
  type RateTable,
} from "./pricing.js";
import { createRatesLoader, type FetchJson } from "./rates.js";
import type { UsageSpeed } from "./records.js";

const rate = (input: number, cacheRead?: number) => ({
  input_cost_per_token: input,
  output_cost_per_token: input * 5,
  ...(cacheRead === undefined ? {} : { cache_read_input_token_cost: cacheRead }),
});

/** A million tokens of each kind. */
const record = (model: string, over: Partial<PricedRecord> = {}): PricedRecord => ({
  model,
  totals: {
    uncachedInputTokens: 1_000_000,
    cachedInputTokens: 1_000_000,
    cacheCreationTokens: 1_000_000,
    outputTokens: 1_000_000,
    reasoningTokens: 500_000,
  },
  reportedCostUsd: null,
  speed: "standard",
  ...over,
});
const inputCost = (table: RateTable, model: string) => lookupRate(table, model)?.inputCostPerToken;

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
  "no-cache-price": {
    ...rate(1e-6),
    input_cost_per_token_priority: 2e-6,
    output_cost_per_token_priority: 1e-5,
  },
});

it.each<[string, UsageSpeed, number]>([
  ["claude-opus-5-5", "standard", 4 + 0.4 + 5 + 20],
  ["gpt-6-astra", "standard", 10 + 1 + 10 + 50],
  ["gpt-6-astra", "fast", 20 + 2 + 20 + 100],
  ["gpt-6-astra", "ultrafast", 60 + 6 + 60 + 300],
  ["long-model", "standard", 4 + 0.4 + 4 + 20],
])("prices a million tokens of each kind with %s at %s speed", (model, speed, costUsd) => {
  expect(priceUsage(table, record(model, { speed })).costUsd).toBeCloseTo(costUsd);
});

it("prices a short prompt below the tier for long ones", () => {
  const { totals } = record("");
  const short = {
    ...totals,
    uncachedInputTokens: 1e5,
    cachedInputTokens: 0,
    cacheCreationTokens: 0,
  };
  const { costUsd } = priceUsage(table, record("long-model", { totals: short }));
  expect(costUsd).toBeCloseTo(0.2 + 10);
});

it("splits a cost by kind of token and names what a faster speed adds", () => {
  expect(priceUsage(table, record("claude-opus-5-5", { speed: "fast" }))).toEqual({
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
});

it("bills cache reads without a price as input, and does not say what they saved", () => {
  const { costUsd, categoryCostUsd } = priceUsage(table, record("no-cache-price"));
  expect([costUsd, categoryCostUsd?.cacheRead]).toEqual([expect.closeTo(8), expect.closeTo(1)]);
  expect(cacheSavingsUsd(table, record("no-cache-price"))).toBeNull();
  expect(cacheSavingsUsd(table, record("no-cache-price", { speed: "fast" }))).toBeNull();
  expect(cacheSavingsUsd(table, record("claude-opus-5-5"))).toBeCloseTo(3.6);
});

it.each([
  ["unknown", 12, 12, "providerReported"],
  ["unknown", -5, 0, "unpriced"],
  ["claude-opus-5-5", -5, 29.4, "modelPriced"],
])("prices %s with a reported cost of %d at %d", (model, reportedCostUsd, costUsd, costSource) => {
  expect(priceUsage(table, record(model, { reportedCostUsd }))).toMatchObject({
    costUsd: expect.closeTo(costUsd),
    costSource,
  });
});

it("prefers the price of the maker, and has none where two makers disagree", () => {
  for (const maker of ["anthropic", "minimax", "moonshot", "zai"]) {
    const prices = { "openrouter/model": rate(9e-6), [`${maker}/model`]: rate(1e-6) };
    expect(inputCost(parseRateTable(prices), "model"), maker).toBe(1e-6);
  }
  const makers = parseRateTable({ "openai/model": rate(1), "xai/model": rate(3) });
  expect(lookupRate(makers, "model")).toBeNull();
});

it("follows aliases to a price, unless they lead nowhere or in a circle", () => {
  const aliases = parseRateTable({
    "openai/model": rate(2e-6, 2e-7),
    "openai/model-latest": { alias_of: "model" },
    chained: { alias_of: "openai/model-latest" },
    "loop-a": { alias_of: "loop-b" },
    "loop-b": { alias_of: "loop-a" },
    dangling: { alias_of: "nowhere" },
  });
  expect(inputCost(aliases, "chained")).toBe(2e-6);
  expect(lookupRate(aliases, "loop-a")).toBeNull();
  expect(lookupRate(aliases, "dangling")).toBeNull();
});

it("saves the prices it fetched and uses them while offline", async () => {
  const cachePath = join(await tempFolder(), "rates.json");
  const loadedAt = async (now: number, fetchJson: FetchJson) => {
    const loader = createRatesLoader({ cachePath, fetchJson, now: () => now });
    await loader.ensure();
    return [loader.info().status, inputCost(loader.table(), "model")];
  };
  expect(await loadedAt(1_000, async () => ({ model: rate(5e-6) }))).toEqual(["fresh", 5e-6]);
  const offline = () => Promise.reject(new Error("offline"));
  expect(await loadedAt(1e12, offline)).toEqual(["cached", 5e-6]);
});

it("has prices where it cannot save them, and saves them once it can", async () => {
  const folder = await tempFolder({ blocked: "a file" });
  const cachePath = join(folder, "blocked/nested/rates.json");
  let now = 1_000_000;
  const loader = createRatesLoader({
    cachePath,
    now: () => now,
    fetchJson: async () => ({ model: rate(1e-6) }),
  });
  await loader.ensure();
  expect(loader.table().size).toBe(1);
  await NodeFS.rm(join(folder, "blocked"));
  now += 60_001;
  await loader.ensure(true);
  expect(existsSync(cachePath)).toBe(true);
});
