import { useRpc } from "@getpaseo/plugin/client";
import { useMemo } from "react";

import { priceSettingsRpc } from "../shared/priceSettings.js";
import { getPluginRpc } from "./forkSdk.js";
import { priceSettingsApi, transportFor, type PriceSettingsApi } from "./priceSettings.js";

/**
 * The price settings of each machine: the app's own host (`localServerId`) goes through the
 * plugin's RPC channel, any other host through the fork's `getPluginRpc`. A machine the official
 * app cannot reach is missing from the map.
 */
export function usePriceSettingsApis(
  serverIds: readonly string[],
  localServerId: string,
): ReadonlyMap<string, PriceSettingsApi> {
  const read = useRpc(priceSettingsRpc.read);
  const write = useRpc(priceSettingsRpc.write);
  const reset = useRpc(priceSettingsRpc.reset);
  const key = serverIds.join("\n");
  return useMemo(() => {
    const local = { read: () => read({}), write, reset };
    return new Map(
      (key === "" ? [] : key.split("\n")).flatMap((serverId) => {
        const transport = transportFor(serverId, localServerId, local, getPluginRpc);
        return transport === null ? [] : [[serverId, priceSettingsApi(transport)] as const];
      }),
    );
  }, [key, localServerId, read, write, reset]);
}
