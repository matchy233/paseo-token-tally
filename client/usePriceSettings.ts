import { useRpc } from "@getpaseo/plugin/client";
import { useMemo } from "react";

import { priceSettingsRpc } from "../shared/priceSettings.js";
import { getPluginRpc } from "./forkSdk.js";
import { priceSettingsApi, transportFor, type PriceSettingsApi } from "./priceSettings.js";

/**
 * The price settings of one machine: the app's own host (`localServerId`) goes through the
 * plugin's RPC channel, any other host through the fork's `getPluginRpc`. Null when the
 * official app cannot reach another host.
 */
export function usePriceSettingsApi(
  serverId: string,
  localServerId: string,
): PriceSettingsApi | null {
  const read = useRpc(priceSettingsRpc.read);
  const write = useRpc(priceSettingsRpc.write);
  return useMemo(() => {
    const local = { read: () => read({}), write };
    const transport = transportFor(serverId, localServerId, local, getPluginRpc);
    return transport === null ? null : priceSettingsApi(transport);
  }, [serverId, localServerId, read, write]);
}
