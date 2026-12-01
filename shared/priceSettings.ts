// Ported from T3 Code (MIT, Copyright (c) 2026 T3 Tools Inc.)
// Source: packages/contracts/src/settings.ts (UsageModelPriceOverride, usagePriceOverrides,
// usageModelAliases).
import { defineSettings, settingsRpc } from "@getpaseo/plugin";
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

export const PRICE_SETTINGS_ID = "pricing";

export const priceSettings = defineSettings({
  id: PRICE_SETTINGS_ID,
  scope: "host",
  version: 1,
  schema: PriceSettings,
});

/** The daemon serves these for the registered settings: read, write against a revision, reset. */
export const priceSettingsRpc = settingsRpc(PRICE_SETTINGS_ID);
