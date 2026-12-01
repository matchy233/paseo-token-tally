import { useRpc } from "@getpaseo/plugin/client";
import { useMemo } from "react";
import type { ZodType } from "zod";
import { getPluginRpc } from "./forkSdk.js";
import {
  type SettingsApi,
  settingsApi,
  type SettingsRpcs,
  transportFor,
  type WireValues,
} from "./settingsApi.js";

/**
 * One settings document on each machine: the app's own host (`localServerId`) goes through the
 * plugin's RPC channel, any other host through the fork's `getPluginRpc`. A machine the official
 * app cannot reach is missing from the map. `rpcs` and `schema` must be module constants.
 */
export function useSettingsApis<Values extends WireValues>(
  rpcs: SettingsRpcs,
  schema: ZodType<Values>,
  serverIds: readonly string[],
  localServerId: string,
): ReadonlyMap<string, SettingsApi<Values>> {
  const read = useRpc(rpcs.read);
  const write = useRpc(rpcs.write);
  const reset = useRpc(rpcs.reset);
  const key = serverIds.join("\n");
  return useMemo(() => {
    const local = { read: () => read({}), write, reset };
    return new Map(
      (key === "" ? [] : key.split("\n")).flatMap((serverId) => {
        const transport = transportFor(rpcs, serverId, localServerId, local, getPluginRpc);
        return transport === null ? [] : [[serverId, settingsApi(transport, schema)] as const];
      }),
    );
  }, [rpcs, schema, key, localServerId, read, write, reset]);
}
