import type { PluginPaseoApi } from "@getpaseo/plugin/client";
import type { QueryClient } from "@tanstack/react-query";
import { type ProviderUsage, reportToProviderUsage } from "./usageReports.js";

export interface LimitsReading {
  readonly providers: readonly ProviderUsage[];
  readonly now: number;
}

export interface LimitsRequest {
  /** A user's explicit refresh: fetches now, manual sources included. */
  readonly forceRefresh?: boolean;
  /** Only these accounts, by `ProviderUsage.reportId`; one left out of the answer is gone. */
  readonly reportIds?: readonly string[];
  /** Each account as it arrives. */
  readonly onUsage?: (usage: ProviderUsage) => void;
}

/** Reads account limits from the host's official `usage.list()`. */
export type LimitsReader = (request?: LimitsRequest) => Promise<LimitsReading>;

/** Returns the official usage reader, or undefined for an app without `usage.list`. */
export function limitsReader(paseo: Partial<PluginPaseoApi>): LimitsReader | undefined {
  const usage = paseo.usage;
  if (typeof usage?.list !== "function") return undefined;
  return async ({ forceRefresh, reportIds, onUsage } = {}) => {
    const { reports } = await usage.list({
      forceRefresh,
      reportIds: reportIds && [...reportIds],
      onReport: onUsage && ((report) => onUsage(reportToProviderUsage(report, Date.now()))),
    });
    const now = Date.now();
    return { providers: reports.map((report) => reportToProviderUsage(report, now)), now };
  };
}

export const USAGE_REPORTS_KEY = ["usage-reports"] as const;

/** A slower, older response never replaces a newer copy of the same report. */
function later(shown: ProviderUsage, next: ProviderUsage): ProviderUsage {
  const older =
    shown.attemptedAt && next.attemptedAt && next.attemptedAt < shown.attemptedAt;
  return older ? shown : next;
}

function upsert(shown: readonly ProviderUsage[], next: ProviderUsage): ProviderUsage[] {
  const at = shown.findIndex((usage) => usage.reportId === next.reportId);
  if (next.reportId === undefined || at < 0) return [...shown, next];
  return shown.map((usage, index) => (index === at ? later(usage, next) : usage));
}

/**
 * The shown accounts after a read answered: cards keep their places and accounts the read did not
 * ask about stay. `reportIds` is what it asked about, or undefined for every account.
 */
function settle(
  shown: readonly ProviderUsage[],
  finished: readonly ProviderUsage[],
  reportIds: readonly string[] | undefined,
): ProviderUsage[] {
  const answered = new Map(finished.map((usage) => [usage.reportId, usage]));
  const kept = shown.flatMap((usage) => {
    if (usage.reportId === undefined) return [];
    const next = answered.get(usage.reportId);
    if (next) {
      answered.delete(usage.reportId);
      return [later(usage, next)];
    }
    return reportIds && !reportIds.includes(usage.reportId) ? [usage] : [];
  });
  return [
    ...kept,
    ...finished.filter(
      (usage) => usage.reportId === undefined || answered.has(usage.reportId),
    ),
  ];
}

/** Reads into the query cache shared by the screen and the sidebar, showing accounts as they arrive. */
export async function readUsageReports(
  client: QueryClient,
  read: LimitsReader,
  request: Omit<LimitsRequest, "onUsage"> = {},
): Promise<LimitsReading> {
  const shown = () => client.getQueryData<LimitsReading>(USAGE_REPORTS_KEY)?.providers ?? [];
  const finished = await read({
    ...request,
    onUsage: (usage) => {
      client.setQueryData<LimitsReading>(USAGE_REPORTS_KEY, {
        providers: upsert(shown(), usage),
        now: Date.now(),
      });
    },
  });
  return { providers: settle(shown(), finished.providers, request.reportIds), now: finished.now };
}
