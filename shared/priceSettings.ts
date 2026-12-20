// Ported from T3 Code (MIT, Copyright (c) 2026 T3 Tools Inc.)
// Source: packages/contracts/src/settings.ts (UsageModelPriceOverride, usagePriceOverrides,
// usageModelAliases).
import { defineSettings, settingsRpc } from "@getpaseo/plugin";
import { ModelPriceOverride, PriceSettings } from "./contracts/settings.js";

export { ModelPriceOverride, PriceSettings };

export const PRICE_SETTINGS_ID = "pricing";

export const priceSettings = defineSettings({
  id: PRICE_SETTINGS_ID,
  scope: "host",
  version: 1,
  schema: PriceSettings,
});

/** The daemon serves these for the registered settings: read, write against a revision, reset. */
export const priceSettingsRpc = settingsRpc(PRICE_SETTINGS_ID);
