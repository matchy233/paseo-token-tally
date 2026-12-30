import { HistorySettings } from "../shared/historySettings.js";
import { retentionShortfall } from "./comparison.js";
import { useHostSettings } from "./useHostSettings.js";

/**
 * The days of history needed when the screen's backend keeps less, null when it keeps enough,
 * undefined until its setting has been read. A backend has one setting for all its machines, whose
 * ids need not include the host's (a self-hosted hub).
 */
export function useRetentionShortfall(
  localServerId: string,
  needed: number | undefined,
): number | null | undefined {
  const { stored } = useHostSettings("history", HistorySettings, localServerId, {
    enabled: needed !== undefined,
    staleTime: 60_000,
  });
  if (needed === undefined || stored === undefined) return undefined;
  const kept = stored.status === "ready" ? stored.values.retentionDays : "unreadable";
  return retentionShortfall([kept], needed);
}
