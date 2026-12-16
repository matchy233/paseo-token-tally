// T3 Code's external usage providers: CLIProxyAPI hubs and HTTP quota sources. Each configured
// source lives in this host's plugin settings; credentials stay on the daemon.
import { defineSettings, settingsRpc } from "@getpaseo/plugin";
import { z } from "zod";

export const UsageSourceId = z
  .string()
  .trim()
  .regex(/^[a-z0-9][a-z0-9-]{0,39}$/, "Use lowercase letters, numbers, and hyphens.");

export const UsageSourceUrl = z
  .string()
  .trim()
  .min(1)
  .refine(
    (value) => {
      try {
        const url = new URL(value);
        return !url.username && !url.password;
      } catch {
        return true;
      }
    },
    { message: "Remove the username and password from the URL; use the token field instead." },
  );

/** Hides any legacy credentials embedded in a stored URL before showing it in the settings list. */
export function displaySourceUrl(raw: string): string {
  try {
    const url = new URL(raw);
    if (!url.username && !url.password) return raw;
    url.username = url.username ? "…" : "";
    url.password = url.password ? "…" : "";
    return url.toString();
  } catch {
    return raw;
  }
}

export const UsageSourceConfig = z.object({
  id: UsageSourceId,
  kind: z.enum(["cliproxy", "http"]),
  label: z.string().trim().max(80).default(""),
  url: UsageSourceUrl,
  /** CLIProxyAPI management key or HTTP quota source bearer token. Empty when not needed. */
  managementKey: z.string().default(""),
  enabled: z.boolean().default(true),
});
export type UsageSourceConfig = z.infer<typeof UsageSourceConfig>;

export const UsageSourcesSettings = z
  .object({
    sources: z.array(UsageSourceConfig).default([]),
  })
  .refine(
    (values) => new Set(values.sources.map((source) => source.id)).size === values.sources.length,
    { path: ["sources"], message: "Source ids must be unique." },
  );
export type UsageSourcesSettings = z.infer<typeof UsageSourcesSettings>;

export const USAGE_SOURCES_SETTINGS_ID = "usage-sources";

export const usageSourcesSettings = defineSettings({
  id: USAGE_SOURCES_SETTINGS_ID,
  scope: "host",
  version: 1,
  schema: UsageSourcesSettings,
});

export const usageSourcesSettingsRpc = settingsRpc(USAGE_SOURCES_SETTINGS_ID);

export function sourceLabel(id: string, config: Pick<UsageSourceConfig, "label" | "url">): string {
  if (config.label.trim()) return config.label.trim();
  const fallback = id.trim() || "Usage limit source";
  try {
    return new URL(config.url).host || fallback;
  } catch {
    return fallback;
  }
}
