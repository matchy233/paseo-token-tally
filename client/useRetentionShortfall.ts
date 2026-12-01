import { useQueries } from "@tanstack/react-query";
import { HistorySettings, historySettingsRpc } from "../shared/historySettings.js";
import { type RetentionSetting, retentionShortfall } from "./comparison.js";
import { historySettingsKey } from "./historyEditor.js";
import type { SettingsReadResult } from "./settingsApi.js";
import { useSettingsApis } from "./useSettingsApis.js";

function setting(read: SettingsReadResult<HistorySettings> | undefined): RetentionSetting {
  return read?.status === "ready" ? read.values.retentionDays : "unreadable";
}

/**
 * The days of history the window before needs when a counted machine keeps less, null when every
 * one keeps enough, undefined until each machine's setting has been read.
 */
export function useRetentionShortfall(
  counted: readonly string[],
  localServerId: string,
  earlierSince: number | undefined,
): number | null | undefined {
  const apis = useSettingsApis(historySettingsRpc, HistorySettings, counted, localServerId);
  return useQueries({
    queries: counted.map((serverId) => {
      const api = apis.get(serverId);
      return {
        queryKey: historySettingsKey(serverId),
        queryFn: () => api!.read(),
        enabled: api !== undefined,
        staleTime: 60_000,
      };
    }),
    combine: (results) => {
      if (earlierSince === undefined) return undefined;
      const settled = results.every(
        (result, index) => !apis.has(counted[index]!) || !result.isPending,
      );
      if (!settled) return undefined;
      return retentionShortfall(
        results.map((result) => setting(result.data)),
        earlierSince,
        Date.now(),
      );
    },
  });
}
