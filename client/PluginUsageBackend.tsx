import { usePaseo, useRpc } from "@getpaseo/plugin/client";
import { type ComponentType, useMemo } from "react";
import { listAntigravityLoginLimits } from "../shared/antigravityLimits.js";
import { listClaudeLoginLimits } from "../shared/claudeLimits.js";
import { historySettingsRpc } from "../shared/historySettings.js";
import { limitsSettingsRpc } from "../shared/limitsSettings.js";
import { priceSettingsRpc } from "../shared/priceSettings.js";
import { getQuotaHistory, recordQuotaSnapshots } from "../shared/quotaHistory.js";
import { listResetCredits, redeemResetCredit } from "../shared/resetCredits.js";
import { getUsageSummary } from "../shared/usage.js";
import { limitsReader } from "./limitsReader.js";
import type { SettingsRpcs, SettingsTransport } from "./settingsApi.js";
import { type UsageBackend, UsageBackendContext } from "./usageBackend.js";

function useSettingsTransport(rpcs: SettingsRpcs): SettingsTransport {
  const read = useRpc(rpcs.read);
  const write = useRpc(rpcs.write);
  const reset = useRpc(rpcs.reset);
  return useMemo(() => ({ read: () => read({}), write, reset }), [read, write, reset]);
}

/** The plugin's own RPCs on the screen's host. */
function usePluginUsageBackend(): UsageBackend {
  const paseo = usePaseo();
  const summarize = useRpc(getUsageSummary);
  const listCredits = useRpc(listResetCredits);
  const redeem = useRpc(redeemResetCredit);
  const listClaudeLogins = useRpc(listClaudeLoginLimits);
  const listAntigravityLogins = useRpc(listAntigravityLoginLimits);
  const readQuotaHistory = useRpc(getQuotaHistory);
  const recordSnapshots = useRpc(recordQuotaSnapshots);
  const history = useSettingsTransport(historySettingsRpc);
  const limits = useSettingsTransport(limitsSettingsRpc);
  const prices = useSettingsTransport(priceSettingsRpc);
  const readLimits = useMemo(() => limitsReader(paseo), [paseo]);
  return useMemo(
    () => ({
      machines: null,
      summarize: (_serverId, input) => summarize(input),
      readLimits,
      listResetCredits: listCredits,
      redeemResetCredit: redeem,
      listClaudeLogins,
      listAntigravityLogins,
      readQuotaHistory,
      recordQuotaSnapshots: recordSnapshots,
      settings: { history, limits, prices },
    }),
    [
      summarize,
      readLimits,
      listCredits,
      redeem,
      listClaudeLogins,
      listAntigravityLogins,
      readQuotaHistory,
      recordSnapshots,
      history,
      limits,
      prices,
    ],
  );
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
