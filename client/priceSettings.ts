import { type ModelPriceOverride, PriceSettings } from "../shared/priceSettings.js";
import {
  settingsApi,
  type SettingsApi,
  type SettingsReadResult,
  type SettingsTransport,
  type SettingsWriteResult,
} from "./settingsApi.js";

export type PriceSettingsReadResult = SettingsReadResult<PriceSettings>;
export type PriceSettingsWriteResult = SettingsWriteResult<PriceSettings>;
export type PriceSettingsApi = SettingsApi<PriceSettings>;

export const priceSettingsApi = (transport: SettingsTransport): PriceSettingsApi =>
  settingsApi(transport, PriceSettings);

function without<Value>(record: Record<string, Value>, model: string): Record<string, Value> {
  return Object.fromEntries(Object.entries(record).filter(([key]) => key !== model.trim()));
}

export function setOverride(
  settings: PriceSettings,
  model: string,
  price: ModelPriceOverride,
): PriceSettings {
  return {
    ...settings,
    priceOverrides: { ...without(settings.priceOverrides, model), [model.trim()]: price },
  };
}

export function removeOverride(settings: PriceSettings, model: string): PriceSettings {
  return { ...settings, priceOverrides: without(settings.priceOverrides, model) };
}

export function setAlias(settings: PriceSettings, model: string, target: string): PriceSettings {
  return {
    ...settings,
    modelAliases: { ...without(settings.modelAliases, model), [model.trim()]: target.trim() },
  };
}

export function removeAlias(settings: PriceSettings, model: string): PriceSettings {
  return { ...settings, modelAliases: without(settings.modelAliases, model) };
}
