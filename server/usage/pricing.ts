// Ported from T3 Code (MIT, Copyright (c) 2026 T3 Tools Inc.)
// Source: apps/server/src/usage/usagePricing.ts.
import type { ModelPriceOverride } from "../../shared/contracts/settings.js";
import type { CategoryCost, TokenTotals } from "../../shared/contracts/usage.js";
import { asObject, finiteNumber, nonEmptyString, type Fields } from "../json.js";
import type { UsageRecord, UsageSpeed } from "./records.js";

export type CostSource = "modelPriced" | "providerReported" | "unpriced";

export interface TokenRates {
  readonly inputCostPerToken: number;
  readonly outputCostPerToken: number;
  /** Null when unpublished: billing falls back to the input rate, but cache savings are unknown. */
  readonly cacheReadCostPerToken: number | null;
  readonly cacheCreationCostPerToken: number;
  /** Cache writes with a 1-hour TTL; the 5-minute rate when unpublished. */
  readonly cacheCreation1hCostPerToken: number;
}

const RATE_FIELDS = [
  "inputCostPerToken",
  "outputCostPerToken",
  "cacheReadCostPerToken",
  "cacheCreationCostPerToken",
  "cacheCreation1hCostPerToken",
] as const satisfies ReadonlyArray<keyof TokenRates>;

interface SpeedRates extends TokenRates {
  readonly fast: TokenRates | null;
  readonly ultrafast: TokenRates | null;
}

/** A request whose prompt exceeds `thresholdTokens` bills every token at this tier. */
interface ContextTier {
  readonly thresholdTokens: number;
  readonly rate: SpeedRates;
}

/** Omits LiteLLM's flex and batches variants, which transcripts do not record. */
export interface ModelRate extends SpeedRates {
  /** Sorted by descending threshold. */
  readonly contextTiers: readonly ContextTier[];
}

export type RateTable = ReadonlyMap<string, ModelRate>;

/** Custom IDs keep their case, provider prefix, and variant suffix. */
export function createOverrideRateTable(
  overrides: Readonly<Record<string, ModelPriceOverride>>,
): RateTable {
  return new Map(
    Object.entries(overrides).map(([model, prices]) => {
      const input = prices.inputCostPerMillionTokens;
      const cacheCreationCostPerToken =
        (prices.cacheWriteCostPerMillionTokens ?? input) / 1_000_000;
      return [
        model.trim(),
        {
          inputCostPerToken: input / 1_000_000,
          outputCostPerToken: prices.outputCostPerMillionTokens / 1_000_000,
          cacheReadCostPerToken: (prices.cacheReadCostPerMillionTokens ?? input) / 1_000_000,
          cacheCreationCostPerToken,
          cacheCreation1hCostPerToken: cacheCreationCostPerToken,
          fast: null,
          ultrafast: null,
          contextTiers: [],
        },
      ];
    }),
  );
}

// Missing cache-write rates fall back to input pricing, and a missing 1-hour write rate to the
// 5-minute one; a missing cache-read rate stays unknown.
function readTokenRates(
  entry: Fields,
  suffix: string,
  standard?: TokenRates,
  outputFallback?: number,
): TokenRates | null {
  const read = (name: string) => finiteNumber(entry[`${name}${suffix}`]);
  const input = read("input_cost_per_token");
  const output = read("output_cost_per_token") ?? outputFallback ?? null;
  if (input === null || output === null) return null;
  // A tier's unpublished cache rate keeps the standard rate's ratio to input.
  const cacheRate = (name: string, field: keyof TokenRates) => {
    const rate = standard?.[field] ?? null;
    const canScale = rate !== null && standard !== undefined && standard.inputCostPerToken > 0;
    return read(name) ?? (canScale ? (rate / standard.inputCostPerToken) * input : null);
  };
  const cacheCreationCostPerToken =
    cacheRate("cache_creation_input_token_cost", "cacheCreationCostPerToken") ?? input;
  return {
    inputCostPerToken: input,
    outputCostPerToken: output,
    cacheReadCostPerToken: cacheRate("cache_read_input_token_cost", "cacheReadCostPerToken"),
    cacheCreationCostPerToken,
    cacheCreation1hCostPerToken:
      cacheRate("cache_creation_input_token_cost_above_1hr", "cacheCreation1hCostPerToken") ??
      cacheCreationCostPerToken,
  };
}

function scaleTokenRates(rates: TokenRates, multiple: number): TokenRates {
  return {
    inputCostPerToken: rates.inputCostPerToken * multiple,
    outputCostPerToken: rates.outputCostPerToken * multiple,
    cacheReadCostPerToken:
      rates.cacheReadCostPerToken === null ? null : rates.cacheReadCostPerToken * multiple,
    cacheCreationCostPerToken: rates.cacheCreationCostPerToken * multiple,
    cacheCreation1hCostPerToken: rates.cacheCreation1hCostPerToken * multiple,
  };
}

function readSpeedRates(entry: Fields, standard: TokenRates, suffix = ""): SpeedRates {
  const multiple = finiteNumber(asObject(entry["provider_specific_entry"])?.["fast"]) ?? 0;
  return {
    ...standard,
    fast:
      multiple > 0
        ? scaleTokenRates(standard, multiple)
        : readTokenRates(entry, `${suffix}_priority`, standard),
    ultrafast: readTokenRates(entry, `${suffix}_ultrafast`, standard),
  };
}

const CONTEXT_TIER_INPUT_KEY =
  /^input_cost_per_token_above_(\d{1,7})k_tokens(?:_priority|_ultrafast)?$/;

// Fields a tier omits fall back to base rates, so a priority-only tier still prices standard requests at base.
function readContextTiers(entry: Fields, base: TokenRates): ContextTier[] {
  const thresholds = Object.keys(entry).flatMap(
    (key) => CONTEXT_TIER_INPUT_KEY.exec(key)?.[1] ?? [],
  );
  return [...new Set(thresholds)]
    .map((threshold) => {
      const suffix = `_above_${threshold}k_tokens`;
      const standard = readTokenRates(entry, suffix, base, base.outputCostPerToken) ?? base;
      return {
        thresholdTokens: Number(threshold) * 1_000,
        rate: readSpeedRates(entry, standard, suffix),
      };
    })
    .toSorted((a, b) => b.thresholdTokens - a.thresholdTokens);
}

// LiteLLM prefixes for the model makers' own APIs; their price beats a cloud's or reseller's for a bare name.
const FIRST_PARTY_PROVIDERS = new Set([
  "anthropic",
  "deepseek",
  "gemini",
  "meta",
  "minimax",
  "mistral",
  "moonshot",
  "openai",
  "xai",
  "zai",
]);

/** A maker's own price beats a reseller's; other prices that disagree leave the bare name unpriced. */
function addBareAliases(table: Map<string, ModelRate>): void {
  const found = new Map<string, { rate: ModelRate | null; isFirstParty: boolean }>();
  for (const [key, rate] of table) {
    const provider = key.slice(0, Math.max(0, key.indexOf("/")));
    // Only Bedrock's base ID gives a bare alias; its regional (us., eu.) and GovCloud IDs carry markups.
    const alias = key.includes("/") ? bareModelName(key) : key.replace(/^anthropic\./, "");
    if (alias === "" || alias === key || table.has(alias)) continue;
    const isFirstParty = FIRST_PARTY_PROVIDERS.has(provider);
    const held = found.get(alias);
    if (held === undefined || (isFirstParty && !held.isFirstParty)) {
      found.set(alias, { rate, isFirstParty });
    } else if (held.rate !== null && isFirstParty === held.isFirstParty) {
      held.rate = mergeAliasRate(held.rate, rate);
    }
  }
  for (const [alias, { rate }] of found) if (rate !== null) table.set(alias, rate);
}

/** Drops models missing input or output rates to avoid understating cost. */
export function parseRateTable(document: unknown): RateTable {
  const table = new Map<string, ModelRate>();
  // Unpriced entries that name another entry in `alias_of`.
  const aliasOf = new Map<string, string>();
  for (const [name, raw] of Object.entries(asObject(document) ?? {})) {
    const key = normalizeRateKey(name);
    const entry = asObject(raw);
    if (key === "" || entry === null) continue;
    const standard = readTokenRates(entry, "");
    const target = normalizeRateKey(nonEmptyString(entry["alias_of"]) ?? "");
    if (standard !== null) {
      const contextTiers = readContextTiers(entry, standard);
      table.set(key, { ...readSpeedRates(entry, standard), contextTiers });
    } else if (target !== "") aliasOf.set(key, target);
  }
  addBareAliases(table);
  // Runs after bare aliases so a target may be a bare name; a chain that loops stays unpriced.
  for (const key of aliasOf.keys()) {
    const seen = new Set<string>();
    let target: string | undefined = key;
    while (target !== undefined && !table.has(target) && !seen.has(target)) {
      seen.add(target);
      target = aliasOf.get(target);
    }
    const rate = table.get(target ?? "");
    if (rate !== undefined) table.set(key, rate);
  }
  return table;
}

const sameTokenRates = (a: TokenRates | null, b: TokenRates | null): boolean =>
  a === b || (a !== null && b !== null && RATE_FIELDS.every((field) => a[field] === b[field]));

// Resellers often omit speed and context tiers, so a missing tier fills from the other entry instead of conflicting.
function mergeSpeedRates(a: SpeedRates, b: SpeedRates): SpeedRates | null {
  const fast = a.fast ?? b.fast;
  const ultrafast = a.ultrafast ?? b.ultrafast;
  if (
    !sameTokenRates(a, b) ||
    !sameTokenRates(fast, b.fast ?? fast) ||
    !sameTokenRates(ultrafast, b.ultrafast ?? ultrafast)
  ) {
    return null;
  }
  return { ...a, fast, ultrafast };
}

function mergeContextTiers(
  a: readonly ContextTier[],
  b: readonly ContextTier[],
): readonly ContextTier[] | null {
  if (a.length === 0) return b;
  if (b.length === 0) return a;
  if (a.length !== b.length) return null;
  const merged: ContextTier[] = [];
  for (const [index, tier] of a.entries()) {
    const other = b[index]!;
    const rate = mergeSpeedRates(tier.rate, other.rate);
    if (tier.thresholdTokens !== other.thresholdTokens || rate === null) return null;
    merged.push({ thresholdTokens: tier.thresholdTokens, rate });
  }
  return merged;
}

function mergeAliasRate(a: ModelRate, b: ModelRate): ModelRate | null {
  const speeds = mergeSpeedRates(a, b);
  const contextTiers = mergeContextTiers(a.contextTiers, b.contextTiers);
  return speeds === null || contextTiers === null ? null : { ...speeds, contextTiers };
}

// A tier without the requested speed keeps the base tier's rate for that speed.
function ratesAt(
  rate: ModelRate,
  { totals, modelCalls }: PricedRecord,
  speed: UsageSpeed,
): TokenRates {
  // Tiers apply per request; a multi-call turn sums its calls, so compare the average.
  const prompt =
    (totals.uncachedInputTokens + totals.cachedInputTokens + totals.cacheCreationTokens) /
    Math.max(1, modelCalls ?? 1);
  const tier = rate.contextTiers.find((tier) => prompt > tier.thresholdTokens)?.rate;
  if (speed === "standard") return tier ?? rate;
  return tier?.[speed] ?? rate[speed] ?? tier ?? rate;
}

const normalizeRateKey = (model: string) => model.trim().toLowerCase();
const bareModelName = (key: string) => key.slice(key.lastIndexOf("/") + 1);

// Synthetic messages are unbilled; bare family names are generation-ambiguous and remain unpriced.
const UNPRICEABLE_MODELS = new Set([
  "<synthetic>",
  "synthetic",
  "opus",
  "sonnet",
  "haiku",
  "fable",
]);

/** Drops Claude's bracketed context variant: the rate table knows only the base tier's name. */
function rateKeyOf(model: string): string | null {
  const key = normalizeRateKey(model).replace(/\[[\s\S]*$/, "");
  const bareName = bareModelName(key);
  return bareName === "" || UNPRICEABLE_MODELS.has(bareName) ? null : key;
}

// Immutable tables permit caching rates across twice-per-record pricing lookups.
const resolvedRates = new WeakMap<RateTable, Map<string, ModelRate | null>>();

export function lookupRate(table: RateTable, model: string): ModelRate | null {
  let resolved = resolvedRates.get(table);
  if (resolved === undefined) resolvedRates.set(table, (resolved = new Map()));
  let rate = resolved.get(model);
  if (rate === undefined) {
    rate = table.get(rateKeyOf(model) ?? "") ?? null;
    resolved.set(model, rate);
  }
  return rate;
}

/** A priceable model the table has no rate for; a newer table may list it. */
export const isUnlistedModel = (table: RateTable, model: string): boolean =>
  rateKeyOf(model) !== null && lookupRate(table, model) === null;

export type PricedRecord = Pick<
  UsageRecord,
  | "model"
  | "rateModel"
  | "totals"
  | "cacheCreation1hTokens"
  | "speed"
  | "modelCalls"
  | "reportedCostUsd"
>;

function recordRate(
  table: RateTable,
  record: PricedRecord,
  overrides?: RateTable,
): ModelRate | null {
  const override = overrides?.get(record.model.trim());
  if (override !== undefined) return override;
  const rate = record.rateModel === undefined ? null : lookupRate(table, record.rateModel);
  return rate ?? lookupRate(table, record.model);
}

export interface PricedUsage {
  readonly costUsd: number;
  readonly costSource: CostSource;
  readonly categoryCostUsd: CategoryCost | null;
  readonly speedPremiumUsd: number;
}

function costByCategory(record: PricedRecord, rates: TokenRates): CategoryCost {
  const { totals } = record;
  const oneHour = Math.min(record.cacheCreation1hTokens ?? 0, totals.cacheCreationTokens);
  return {
    input: totals.uncachedInputTokens * rates.inputCostPerToken,
    cacheRead: totals.cachedInputTokens * (rates.cacheReadCostPerToken ?? rates.inputCostPerToken),
    cacheWrite:
      (totals.cacheCreationTokens - oneHour) * rates.cacheCreationCostPerToken +
      oneHour * rates.cacheCreation1hCostPerToken,
    output: totals.outputTokens * rates.outputCostPerToken,
  };
}

const sumCategories = (cost: CategoryCost): number =>
  cost.input + cost.cacheRead + cost.cacheWrite + cost.output;

const unsplitCost = (costUsd: number, costSource: CostSource): PricedUsage => ({
  costUsd,
  costSource,
  categoryCostUsd: null,
  speedPremiumUsd: 0,
});

// A custom price replaces the provider's cost too.
function reportedCost(record: PricedRecord, overrides?: RateTable): number | null {
  const cost = overrides?.has(record.model.trim()) ? null : finiteNumber(record.reportedCostUsd);
  return cost !== null && cost >= 0 ? cost : null;
}

/** Reasoning tokens are already included in outputTokens; do not charge twice. */
export function priceUsage(
  table: RateTable,
  record: PricedRecord,
  overrides?: RateTable,
): PricedUsage {
  const rate = recordRate(table, record, overrides);
  const reported = reportedCost(record, overrides);
  const listCost = rate && costByCategory(record, ratesAt(rate, record, record.speed));
  const listCostUsd = listCost === null ? 0 : sumCategories(listCost);
  if (rate === null || listCost === null || (reported !== null && listCostUsd <= 0)) {
    return reported === null
      ? unsplitCost(0, "unpriced")
      : unsplitCost(reported, "providerReported");
  }
  const standardCostUsd =
    record.speed === "standard"
      ? listCostUsd
      : sumCategories(costByCategory(record, ratesAt(rate, record, "standard")));
  const scale = reported === null ? 1 : reported / listCostUsd;
  return {
    costUsd: reported ?? listCostUsd,
    costSource: reported === null ? "modelPriced" : "providerReported",
    categoryCostUsd: {
      input: listCost.input * scale,
      cacheRead: listCost.cacheRead * scale,
      cacheWrite: listCost.cacheWrite * scale,
      output: listCost.output * scale,
    },
    speedPremiumUsd: (listCostUsd - standardCostUsd) * scale,
  };
}

/** Null when the model or its cache-read rate has no known price. */
export function cacheSavingsUsd(
  table: RateTable,
  record: PricedRecord,
  overrides?: RateTable,
): number | null {
  const rate = recordRate(table, record, overrides);
  const rates = rate && ratesAt(rate, record, record.speed);
  if (rates === null || rates.cacheReadCostPerToken === null) return null;
  return record.totals.cachedInputTokens * (rates.inputCostPerToken - rates.cacheReadCostPerToken);
}
