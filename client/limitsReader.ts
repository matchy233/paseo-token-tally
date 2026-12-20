import type { PluginPaseoApi } from "@getpaseo/plugin/client";
import { type ProviderUsage, readingToProviderUsage } from "./usageReports.js";

export interface LimitsReading {
  readonly providers: readonly ProviderUsage[];
  readonly now: number;
}

/** Reads every account's limits from the host's official `providers.listUsage()`. */
export type LimitsReader = () => Promise<LimitsReading>;

function listedUsage(providers: PluginPaseoApi["providers"]): LimitsReader {
  return async () => {
    const list = await providers.listUsage();
    return {
      providers: list.providers.map((reading) => readingToProviderUsage(reading, list.fetchedAt)),
      now: Date.now(),
    };
  };
}

/** Returns the official provider usage reader, or undefined for an app without `listUsage`. */
export function limitsReader(paseo: Partial<PluginPaseoApi>): LimitsReader | undefined {
  if (typeof paseo.providers?.listUsage === "function") return listedUsage(paseo.providers);
  return undefined;
}
