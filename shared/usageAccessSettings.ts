// Ported from T3 Code's per-provider usage access: each agent's history is read only after the
// user allows it. Token Tally keeps one host-scoped answer per supported usage provider.
import { defineSettings, settingsRpc } from "@getpaseo/plugin";
import { z } from "zod";
import { UsageProvider } from "./usage.js";

export const PROVIDER_ACCESS_KEYS = UsageProvider.options;

export const ALL_PROVIDERS_ALLOWED = {
  codex: true,
  claude: true,
  grok: true,
  cursor: true,
  opencode: true,
  antigravity: true,
  pi: true,
  muse: true,
  copilot: true,
  omp: true,
  kilo: true,
  hermes: true,
  lmstudio: true,
} as const satisfies Record<UsageProvider, boolean>;

export const ProviderAccess = z.object({
  codex: z.boolean().default(true),
  claude: z.boolean().default(true),
  grok: z.boolean().default(true),
  cursor: z.boolean().default(true),
  opencode: z.boolean().default(true),
  antigravity: z.boolean().default(true),
  pi: z.boolean().default(true),
  muse: z.boolean().default(true),
  copilot: z.boolean().default(true),
  omp: z.boolean().default(true),
  kilo: z.boolean().default(true),
  hermes: z.boolean().default(true),
  lmstudio: z.boolean().default(true),
});
export type ProviderAccess = z.infer<typeof ProviderAccess>;

/** Until the first answer arrives, nothing is read. */
export const UsageAccessSettings = z.object({
  answered: z.boolean().default(false),
  allowed: ProviderAccess.default(ALL_PROVIDERS_ALLOWED),
});
export type UsageAccessSettings = z.infer<typeof UsageAccessSettings>;

export const USAGE_ACCESS_SETTINGS_ID = "usage-access";

export const usageAccessSettings = defineSettings({
  id: USAGE_ACCESS_SETTINGS_ID,
  scope: "host",
  version: 1,
  schema: UsageAccessSettings,
});

/** The daemon serves these for the registered settings: read, write against a revision, reset. */
export const usageAccessSettingsRpc = settingsRpc(USAGE_ACCESS_SETTINGS_ID);

export function allowedProviderSet(
  values: Pick<UsageAccessSettings, "allowed">,
): ReadonlySet<UsageProvider> {
  return new Set(PROVIDER_ACCESS_KEYS.filter((provider) => values.allowed[provider]));
}
