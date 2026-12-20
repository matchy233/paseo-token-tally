// Ported from T3 Code (MIT, Copyright (c) 2026 T3 Tools Inc.)
// Source: apps/server/src/usage/usagePricing.ts.
import type { ModelPriceOverride } from "../../shared/contracts/settings.js";
import type { CategoryCost, TokenTotals } from "../../shared/contracts/usage.js";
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
      const cacheCreationCostPerToken =
        (prices.cacheWriteCostPerMillionTokens ?? prices.inputCostPerMillionTokens) / 1_000_000;
      return [
        model.trim(),
        {
          inputCostPerToken: prices.inputCostPerMillionTokens / 1_000_000,
          outputCostPerToken: prices.outputCostPerMillionTokens / 1_000_000,
          cacheReadCostPerToken:
            (prices.cacheReadCostPerMillionTokens ?? prices.inputCostPerMillionTokens) / 1_000_000,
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

type LiteLlmEntry = Readonly<Record<string, unknown>>;

function finiteNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

type CacheRateField =
  | "cacheReadCostPerToken"
  | "cacheCreationCostPerToken"
  | "cacheCreation1hCostPerToken";

/** A tier's unpublished cache rate keeps the standard rate's ratio to input. */
function standardCacheRateAt(
  standard: TokenRates | undefined,
  field: CacheRateField,
  input: number,
): number | null {
  const rate = standard?.[field] ?? null;
  if (standard === undefined || rate === null || standard.inputCostPerToken <= 0) return null;
  return (rate / standard.inputCostPerToken) * input;
}

// Missing cache-write rates fall back to input pricing, and a missing 1-hour write rate to the
// 5-minute one; a missing cache-read rate stays unknown.
function readTokenRates(
  entry: LiteLlmEntry,
  suffix: string,
  standard?: TokenRates,
  outputFallback?: number,
): TokenRates | null {
  const input = finiteNumber(entry[`input_cost_per_token${suffix}`]);
  const output = finiteNumber(entry[`output_cost_per_token${suffix}`]) ?? outputFallback ?? null;
  if (input === null || output === null) return null;
  const cacheRate = <Fallback extends number | null>(
    name: string,
    field: CacheRateField,
    fallback: Fallback,
  ): number | Fallback =>
    finiteNumber(entry[`${name}${suffix}`]) ??
    standardCacheRateAt(standard, field, input) ??
    fallback;
  const cacheCreationCostPerToken = cacheRate(
    "cache_creation_input_token_cost",
    "cacheCreationCostPerToken",
    input,
  );
  return {
    inputCostPerToken: input,
    outputCostPerToken: output,
    cacheReadCostPerToken: cacheRate("cache_read_input_token_cost", "cacheReadCostPerToken", null),
    cacheCreationCostPerToken,
    cacheCreation1hCostPerToken: cacheRate(
      "cache_creation_input_token_cost_above_1hr",
      "cacheCreation1hCostPerToken",
      cacheCreationCostPerToken,
    ),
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

function fastMultiplier(entry: LiteLlmEntry): number | null {
  const specific = entry["provider_specific_entry"];
  if (typeof specific !== "object" || specific === null) return null;
  const fast = finiteNumber((specific as Record<string, unknown>)["fast"]);
  return fast !== null && fast > 0 ? fast : null;
}

function readSpeedRates(entry: LiteLlmEntry, standard: TokenRates, suffix = ""): SpeedRates {
  const multiple = fastMultiplier(entry);
  return {
    ...standard,
    fast:
      multiple === null
        ? readTokenRates(entry, `${suffix}_priority`, standard)
        : scaleTokenRates(standard, multiple),
    ultrafast: readTokenRates(entry, `${suffix}_ultrafast`, standard),
  };
}

const CONTEXT_TIER_INPUT_KEY =
  /^input_cost_per_token_above_(\d{1,7})k_tokens(?:_priority|_ultrafast)?$/;

// Fields a tier omits fall back to base rates, so a priority-only tier still prices standard requests at base.
function readContextTiers(entry: LiteLlmEntry, base: TokenRates): ContextTier[] {
  const thresholds = new Set<string>();
  for (const key of Object.keys(entry)) {
    const match = CONTEXT_TIER_INPUT_KEY.exec(key);
    if (match !== null) thresholds.add(match[1]!);
  }
  return [...thresholds]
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

function readModelRate(raw: unknown): ModelRate | null {
  if (typeof raw !== "object" || raw === null) return null;
  const entry = raw as LiteLlmEntry;
  const standard = readTokenRates(entry, "");
  if (standard === null) return null;
  return {
    ...readSpeedRates(entry, standard),
    contextTiers: readContextTiers(entry, standard),
  };
}

interface ListedRates {
  readonly table: Map<string, ModelRate>;
  /** Unpriced entries that name another entry in `alias_of`, by normalized key. */
  readonly aliasOf: Map<string, string>;
}

function aliasTarget(raw: unknown): string | null {
  if (typeof raw !== "object" || raw === null) return null;
  const target = (raw as LiteLlmEntry)["alias_of"];
  if (typeof target !== "string") return null;
  const key = normalizeRateKey(target);
  return key.length > 0 ? key : null;
}

function readListedRates(document: unknown): ListedRates {
  const listed: ListedRates = { table: new Map(), aliasOf: new Map() };
  if (typeof document !== "object" || document === null) return listed;
  for (const [name, raw] of Object.entries(document as Record<string, unknown>)) {
    const key = normalizeRateKey(name);
    if (key.length === 0) continue;
    const rate = readModelRate(raw);
    const target = rate === null ? aliasTarget(raw) : null;
    if (rate !== null) listed.table.set(key, rate);
    else if (target !== null) listed.aliasOf.set(key, target);
  }
  return listed;
}

// Runs after bare aliases so a target may be a bare name; a chain that loops stays unpriced.
function addAliasOfRates(table: Map<string, ModelRate>, aliasOf: ReadonlyMap<string, string>) {
  for (const key of aliasOf.keys()) {
    if (table.has(key)) continue;
    const seen = new Set<string>();
    let target: string | undefined = key;
    while (target !== undefined && !table.has(target) && !seen.has(target)) {
      seen.add(target);
      target = aliasOf.get(target);
    }
    const rate = target === undefined ? undefined : table.get(target);
    if (rate !== undefined) table.set(key, rate);
  }
}

interface AliasCandidate {
  rate: ModelRate | null;
  firstParty: boolean;
}

function bareAlias(
  table: RateTable,
  key: string,
): { alias: string; firstParty: boolean } | null {
  const slash = key.indexOf("/");
  const alias = slash === -1 ? bedrockBaseModelName(key) : bareModelName(key);
  if (alias.length === 0 || alias === key || table.has(alias)) return null;
  return {
    alias,
    firstParty: slash !== -1 && FIRST_PARTY_PROVIDERS.has(key.slice(0, slash)),
  };
}

function collectAlias(
  candidates: Map<string, AliasCandidate>,
  table: RateTable,
  key: string,
  rate: ModelRate,
): void {
  const candidate = bareAlias(table, key);
  if (candidate === null) return;
  const { alias, firstParty } = candidate;
  const held = candidates.get(alias);
  if (held === undefined || (firstParty && !held.firstParty)) {
    candidates.set(alias, { rate, firstParty });
  } else if (held.rate !== null && firstParty === held.firstParty) {
    candidates.set(alias, { rate: mergeAliasRate(held.rate, rate), firstParty });
  }
}

function addBareAliases(table: Map<string, ModelRate>): void {
  const candidates = new Map<string, AliasCandidate>();
  for (const [key, rate] of table) collectAlias(candidates, table, key, rate);
  for (const [alias, { rate }] of candidates) {
    if (rate !== null) table.set(alias, rate);
  }
}

/** Drops models missing input or output rates to avoid understating cost. */
export function parseRateTable(document: unknown): RateTable {
  const { table, aliasOf } = readListedRates(document);
  addBareAliases(table);
  addAliasOfRates(table, aliasOf);
  return table;
}

function sameTokenRates(a: TokenRates | null, b: TokenRates | null): boolean {
  if (a === null || b === null) return a === b;
  return (
    a.inputCostPerToken === b.inputCostPerToken &&
    a.outputCostPerToken === b.outputCostPerToken &&
    a.cacheReadCostPerToken === b.cacheReadCostPerToken &&
    a.cacheCreationCostPerToken === b.cacheCreationCostPerToken &&
    a.cacheCreation1hCostPerToken === b.cacheCreation1hCostPerToken
  );
}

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

function promptTokens(totals: TokenTotals): number {
  return totals.uncachedInputTokens + totals.cachedInputTokens + totals.cacheCreationTokens;
}

// A tier without the requested speed keeps the base tier's rate for that speed.
function ratesAt(
  rate: ModelRate,
  speed: UsageSpeed,
  totals: TokenTotals,
  modelCalls?: number,
): TokenRates {
  // Tiers apply per request; a multi-call turn sums its calls, so compare the average.
  const prompt = promptTokens(totals) / Math.max(1, modelCalls ?? 1);
  const tier = rate.contextTiers.find((tier) => prompt > tier.thresholdTokens)?.rate;
  if (speed === "standard") return tier ?? rate;
  return tier?.[speed] ?? rate[speed] ?? tier ?? rate;
}

function normalizeRateKey(model: string): string {
  return model.trim().toLowerCase();
}

function bareModelName(key: string): string {
  const slash = key.lastIndexOf("/");
  return slash === -1 ? key : key.slice(slash + 1);
}

// Only Bedrock's base ID gives a bare alias; its regional (us., eu.) and GovCloud IDs carry markups.
function bedrockBaseModelName(key: string): string {
  return key.startsWith("anthropic.") ? key.slice("anthropic.".length) : key;
}

// Price Claude's bracketed context variants at the base tier, the only name the rate table knows.
function stripVariantSuffix(key: string): string {
  const bracket = key.indexOf("[");
  return bracket === -1 ? key : key.slice(0, bracket);
}

// Synthetic messages are unbilled; bare family names are generation-ambiguous and remain unpriced.
const UNPRICEABLE_MODELS = new Set([
  "<synthetic>",
  "synthetic",
  "opus",
  "sonnet",
  "haiku",
  "fable",
]);

// Immutable tables permit caching rates across twice-per-record pricing lookups.
const resolvedRates = new WeakMap<RateTable, Map<string, ModelRate | null>>();

export function lookupRate(table: RateTable, model: string): ModelRate | null {
  let resolved = resolvedRates.get(table);
  if (resolved === undefined) {
    resolved = new Map();
    resolvedRates.set(table, resolved);
  }
  let rate = resolved.get(model);
  if (rate === undefined) {
    rate = resolveRate(table, model);
    resolved.set(model, rate);
  }
  return rate;
}

/** A priceable model the table has no rate for; a newer table may list it. */
export function isUnlistedModel(table: RateTable, model: string): boolean {
  const bareName = bareModelName(stripVariantSuffix(normalizeRateKey(model)));
  return (
    bareName.length > 0 && !UNPRICEABLE_MODELS.has(bareName) && lookupRate(table, model) === null
  );
}

function resolveRate(table: RateTable, model: string): ModelRate | null {
  const key = stripVariantSuffix(normalizeRateKey(model));
  const bareName = bareModelName(key);
  if (bareName.length === 0 || UNPRICEABLE_MODELS.has(bareName)) return null;
  return table.get(key) ?? null;
}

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

function sumCategories(cost: CategoryCost): number {
  return cost.input + cost.cacheRead + cost.cacheWrite + cost.output;
}

function speedPremiumUsd(
  record: PricedRecord,
  rate: ModelRate,
  listCostUsd: number,
): number {
  if (record.speed === "standard") return 0;
  const standard = costByCategory(
    record,
    ratesAt(rate, "standard", record.totals, record.modelCalls),
  );
  return listCostUsd - sumCategories(standard);
}

function unsplitCost(costUsd: number, costSource: CostSource): PricedUsage {
  return { costUsd, costSource, categoryCostUsd: null, speedPremiumUsd: 0 };
}

function finiteCost(value: number | null): number | null {
  return value !== null && Number.isFinite(value) && value >= 0 ? value : null;
}

// A custom price replaces the provider's cost too.
function reportedCost(record: PricedRecord, overrides?: RateTable): number | null {
  return overrides?.has(record.model.trim()) ? null : finiteCost(record.reportedCostUsd);
}

/** Reasoning tokens are already included in outputTokens; do not charge twice. */
export function priceUsage(
  table: RateTable,
  record: PricedRecord,
  overrides?: RateTable,
): PricedUsage {
  const rate = recordRate(table, record, overrides);
  const reported = reportedCost(record, overrides);
  if (rate === null) {
    return reported === null
      ? unsplitCost(0, "unpriced")
      : unsplitCost(reported, "providerReported");
  }

  const listCost = costByCategory(
    record,
    ratesAt(rate, record.speed, record.totals, record.modelCalls),
  );
  const listCostUsd = sumCategories(listCost);
  if (reported !== null && listCostUsd <= 0) return unsplitCost(reported, "providerReported");
  const premiumUsd = speedPremiumUsd(record, rate, listCostUsd);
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
    speedPremiumUsd: premiumUsd * scale,
  };
}

/** Null when the model or its cache-read rate has no known price. */
export function cacheSavingsUsd(
  table: RateTable,
  record: PricedRecord,
  overrides?: RateTable,
): number | null {
  const rate = recordRate(table, record, overrides);
  if (rate === null) return null;
  const rates = ratesAt(rate, record.speed, record.totals, record.modelCalls);
  if (rates.cacheReadCostPerToken === null) return null;
  return record.totals.cachedInputTokens * (rates.inputCostPerToken - rates.cacheReadCostPerToken);
}
