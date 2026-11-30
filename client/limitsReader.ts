import type { PluginPaseoApi } from "@getpaseo/plugin/client";
import { type UsageReportsApi, usageReportsApi } from "./forkSdk.js";
import {
  type ProviderUsage,
  readingToProviderUsage,
  reportToProviderUsage,
  type UsageReportEntry,
} from "./usageReports.js";

export interface LimitsReading {
  readonly providers: readonly ProviderUsage[];
  readonly now: number;
}

/** Reads every account's limits; `onPartial` sees the cards so far while slow sources answer. */
export type LimitsReader = (
  forceRefresh: boolean,
  onPartial: (reading: LimitsReading) => void,
) => Promise<LimitsReading>;

function streamedReports(api: UsageReportsApi): LimitsReader {
  const reading = (reports: Iterable<UsageReportEntry>): LimitsReading => {
    const now = Date.now();
    return { providers: [...reports].map((report) => reportToProviderUsage(report, now)), now };
  };
  return async (forceRefresh, onPartial) => {
    const seen = new Map<string, UsageReportEntry>();
    const { reports } = await api.listReports({ forceRefresh }, (report) => {
      seen.set(report.id, report);
      onPartial(reading(seen.values()));
    });
    return reading(reports);
  };
}

// The legacy list answers from the host's cache all at once and has no way to force a refetch.
function listedUsage(providers: PluginPaseoApi["providers"]): LimitsReader {
  return async () => {
    const list = await providers.listUsage();
    return {
      providers: list.providers.map((reading) => readingToProviderUsage(reading, list.fetchedAt)),
      now: Date.now(),
    };
  };
}

/**
 * The fork's streamed reports when the app supplies them, else the official provider usage list;
 * undefined for an app with neither.
 */
export function limitsReader(paseo: Partial<PluginPaseoApi>): LimitsReader | undefined {
  const reports = usageReportsApi(paseo);
  if (reports) return streamedReports(reports);
  if (typeof paseo.providers?.listUsage === "function") return listedUsage(paseo.providers);
  return undefined;
}
