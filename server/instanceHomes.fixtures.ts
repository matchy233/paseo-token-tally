import type { ProviderConfigClient } from "./instanceHomes.js";

/**
 * A Paseo with these providers in its config, and the folders it manages for them. Like Paseo
 * 0.23 it answers its first snapshot before it has read the settings of instances.
 */
export function paseoWithProviders(
  providers: Readonly<Record<string, unknown>>,
  managed: Readonly<Record<string, string>> = {},
) {
  let snapshots = 0;
  return {
    config: { get: async () => ({ config: { providers } }) },
    providers: {
      snapshot: async () => {
        snapshots += 1;
        const entries = Object.entries(managed).map(([provider, managedDirPath]) =>
          snapshots === 1 ? { provider } : { provider, instanceSettings: { managedDirPath } },
        );
        return { entries };
      },
    },
  } satisfies ProviderConfigClient;
}

/** A second Codex account in Paseo's config. */
export const codexInstance = (instanceSettings: unknown, more: object = {}) => ({
  extends: "codex",
  instanceSettings,
  ...more,
});
