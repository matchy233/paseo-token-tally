import { useQuery } from "@tanstack/react-query";
import type { ZodType } from "zod";
import { settingsApi, type WireValues } from "./settingsApi.js";
import { type UsageBackend, useUsageBackend } from "./usageBackend.js";

type SettingsDocument = keyof UsageBackend["settings"];

export const settingsKey = (document: SettingsDocument, serverId: string | undefined) =>
  ["settings", document, serverId] as const;

/** The last save of each document. The next one waits for it, or the two would conflict. */
const saves = new Map<string, Promise<unknown>>();

/** One settings document of the screen's host, and the calls that change it. */
export function useHostSettings<Values extends WireValues>(
  document: SettingsDocument,
  schema: ZodType<Values>,
  serverId: string | undefined,
  { enabled, staleTime = 0 }: { readonly enabled: boolean; readonly staleTime?: number },
) {
  const api = settingsApi(useUsageBackend().settings[document], schema);
  const queryKey = settingsKey(document, serverId);
  const { data, isLoading } = useQuery({ queryKey, queryFn: api.read, enabled, staleTime });
  const save: typeof api.save = (...change) => {
    const name = queryKey.join(" ");
    const run = () => api.save(...change);
    const saved = (saves.get(name) ?? Promise.resolve()).then(run, run);
    saves.set(name, saved);
    return saved;
  };
  return { ...api, save, stored: data, loading: isLoading };
}
