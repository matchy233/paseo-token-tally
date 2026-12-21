import { useMemo } from "react";
import type { ZodType } from "zod";
import { type SettingsApi, settingsApi, type WireValues } from "./settingsApi.js";
import { type UsageBackend, useUsageBackend } from "./usageBackend.js";

/**
 * Settings API of the current host (`localServerId`), through the screen's Usage backend.
 * `schema` must be a module constant.
 */
export function useSettingsApis<Values extends WireValues>(
  document: keyof UsageBackend["settings"],
  schema: ZodType<Values>,
  serverIds: readonly string[],
  localServerId: string,
): ReadonlyMap<string, SettingsApi<Values>> {
  const transport = useUsageBackend().settings[document];
  const includesLocal = serverIds.includes(localServerId);
  return useMemo(() => {
    if (!includesLocal) return new Map();
    return new Map([[localServerId, settingsApi(transport, schema)]]);
  }, [schema, includesLocal, localServerId, transport]);
}
