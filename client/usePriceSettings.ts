import { useRpc } from "@getpaseo/plugin/client";
import { useMemo } from "react";

import { priceSettingsRpc } from "../shared/priceSettings.js";
import { getPluginRpc } from "./forkSdk.js";
import {
  hostTransport,
  priceSettingsApi,
  type PriceSettingsApi,
  type PriceSettingsTransport,
} from "./priceSettings.js";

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
    let transport: PriceSettingsTransport | null = null;
    if (serverId === localServerId) transport = { read: () => read({}), write };
    else if (getPluginRpc !== undefined) transport = hostTransport(getPluginRpc(serverId));
    return transport === null ? null : priceSettingsApi(transport);
  }, [serverId, localServerId, read, write]);
}
