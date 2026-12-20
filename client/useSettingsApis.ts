import { useRpc } from "@getpaseo/plugin/client";
import { useMemo } from "react";
import type { ZodType } from "zod";
import {
  type SettingsApi,
  settingsApi,
  type SettingsRpcs,
  type WireValues,
} from "./settingsApi.js";

/**
 * Settings API bound to the current host (`localServerId`) through the plugin RPC channel.
 * `rpcs` and `schema` must be module constants.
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
  const includesLocal = serverIds.includes(localServerId);
  return useMemo(() => {
    if (!includesLocal) return new Map();
    const local = { read: () => read({}), write, reset };
    return new Map([[localServerId, settingsApi(local, schema)]]);
  }, [schema, includesLocal, localServerId, read, write, reset]);
}
