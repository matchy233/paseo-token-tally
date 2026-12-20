// Ported from T3 Code (MIT, Copyright (c) 2026 T3 Tools Inc.)
// Pure settings schemas and types with zero runtime plugin-framework dependency.
import { z } from "zod";

const TokenPrice = z.number().finite().nonnegative();
const ModelId = z.string().trim().min(1);

/** USD per million tokens. Omitted cache rates use the input rate. */
export const ModelPriceOverride = z.object({
  inputCostPerMillionTokens: TokenPrice,
  outputCostPerMillionTokens: TokenPrice,
  cacheReadCostPerMillionTokens: TokenPrice.optional(),
  cacheWriteCostPerMillionTokens: TokenPrice.optional(),
});
export type ModelPriceOverride = z.infer<typeof ModelPriceOverride>;

export const PriceSettings = z.object({
  /** Exact model IDs, applied to past and future usage on this machine. */
  priceOverrides: z.record(ModelId, ModelPriceOverride).default({}),
  /** Model ID to the model its usage counts as; the mapped model is priced and reported as its target. */
  modelAliases: z.record(ModelId, ModelId).default({}),
});
export type PriceSettings = z.infer<typeof PriceSettings>;

export const DEFAULT_RETENTION_DAYS = 90;

export const HistorySettings = z.object({
  /** Days of saved transcript parses to keep; `null` keeps them all. */
  retentionDays: z.number().int().min(1).nullable().default(DEFAULT_RETENTION_DAYS),
});
export type HistorySettings = z.infer<typeof HistorySettings>;
