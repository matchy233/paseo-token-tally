import { useQuery } from "@tanstack/react-query";
import type { ZodType } from "zod";
import { settingsApi, type WireValues } from "./settingsApi.js";
import { type UsageBackend, useUsageBackend } from "./usageBackend.js";

type SettingsDocument = keyof UsageBackend["settings"];

export const settingsKey = (document: SettingsDocument, serverId: string | undefined) =>
  ["settings", document, serverId] as const;

/** One settings document of the screen's host, and the calls that change it. */
export function useHostSettings<Values extends WireValues>(
  document: SettingsDocument,
  schema: ZodType<Values>,
  serverId: string | undefined,
  { enabled, staleTime = 0 }: { readonly enabled: boolean; readonly staleTime?: number },
) {
  const api = settingsApi(useUsageBackend().settings[document], schema);
  const { data, isLoading } = useQuery({
    queryKey: settingsKey(document, serverId),
    queryFn: api.read,
    enabled,
    staleTime,
  });
  return { ...api, stored: data, loading: isLoading };
}
