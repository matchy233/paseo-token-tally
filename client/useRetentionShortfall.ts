import { useQuery } from "@tanstack/react-query";
import { HistorySettings } from "../shared/historySettings.js";
import { retentionShortfall } from "./comparison.js";
import { historySettingsKey } from "./historyEditor.js";
import { settingsApi } from "./settingsApi.js";
import { useUsageBackend } from "./usageBackend.js";

/**
 * The days of history needed when the screen's backend keeps less, null when it keeps enough,
 * undefined until its setting has been read. A backend has one setting for all its machines, whose
 * ids need not include the host's (a self-hosted hub).
 */
export function useRetentionShortfall(
  localServerId: string,
  needed: number | undefined,
): number | null | undefined {
  const transport = useUsageBackend().settings.history;
  const { data: read } = useQuery({
    queryKey: historySettingsKey(localServerId),
    queryFn: () => settingsApi(transport, HistorySettings).read(),
    enabled: needed !== undefined,
    staleTime: 60_000,
  });
  if (needed === undefined || read === undefined) return undefined;
  const kept = read.status === "ready" ? read.values.retentionDays : "unreadable";
  return retentionShortfall([kept], needed);
}
