import { usePaseo, useRpc } from "@getpaseo/plugin/client";
import { type ComponentType, useCallback, useMemo } from "react";
import { listAntigravityLoginLimits } from "../shared/antigravityLimits.js";
import { listClaudeLoginLimits } from "../shared/claudeLimits.js";
import type { UsageSummaryInput } from "../shared/contracts/usage.js";
import { historySettingsRpc } from "../shared/historySettings.js";
import { limitsSettingsRpc } from "../shared/limitsSettings.js";
import { priceSettingsRpc } from "../shared/priceSettings.js";
import { getQuotaHistory, recordQuotaSnapshots } from "../shared/quotaHistory.js";
import { listResetCredits, redeemResetCredit } from "../shared/resetCredits.js";
import { getUsageSummary } from "../shared/usage.js";
import { limitsReader } from "./limitsReader.js";
import type { SettingsRpcs, SettingsTransport } from "./settingsApi.js";
import { type UsageBackend, UsageBackendContext } from "./usageBackend.js";

/** The same object while its fields are the same; a caller always passes the same field names. */
function useStable<Fields extends object>(fields: Fields): Fields {
  return useMemo(() => fields, Object.values(fields));
}

function useSettingsTransport(rpcs: SettingsRpcs): SettingsTransport {
  const read = useRpc(rpcs.read);
  return useStable({
    read: useCallback(() => read({}), [read]),
    write: useRpc(rpcs.write),
    reset: useRpc(rpcs.reset),
  });
}

/** The plugin's own RPCs on the screen's host. */
function usePluginUsageBackend(): UsageBackend {
  const paseo = usePaseo();
  const summarize = useRpc(getUsageSummary);
  const settings = useStable({
    history: useSettingsTransport(historySettingsRpc),
    limits: useSettingsTransport(limitsSettingsRpc),
    prices: useSettingsTransport(priceSettingsRpc),
  });
  return useStable({
    machines: null,
    summarize: useCallback(
      (_serverId: string, input: UsageSummaryInput) => summarize(input),
      [summarize],
    ),
    readLimits: useMemo(() => limitsReader(paseo), [paseo]),
    listResetCredits: useRpc(listResetCredits),
    redeemResetCredit: useRpc(redeemResetCredit),
    listClaudeLogins: useRpc(listClaudeLoginLimits),
    listAntigravityLogins: useRpc(listAntigravityLoginLimits),
    readQuotaHistory: useRpc(getQuotaHistory),
    recordQuotaSnapshots: useRpc(recordQuotaSnapshots),
    settings,
  });
}

/** Gives a plugin screen the plugin's own RPCs as its Usage backend. */
export function withPluginUsageBackend<Props extends object>(
  Screen: ComponentType<Props>,
): ComponentType<Props> {
  return function PluginBackedScreen(props: Props) {
    return (
      <UsageBackendContext.Provider value={usePluginUsageBackend()}>
        <Screen {...props} />
      </UsageBackendContext.Provider>
    );
  };
}
