import { allowedProviderSet, type UsageAccessSettings } from "../shared/usageAccessSettings.js";
import { UsageProvider } from "../shared/usage.js";

export type UsageAccessRead =
  | { readonly status: "ready"; readonly values: UsageAccessSettings }
  | { readonly status: "invalid"; readonly error: string };

/** No access settings source means the service runs in unit tests with every provider allowed. */
export async function allowedProvidersFor(
  read: (() => Promise<UsageAccessRead>) | undefined,
): Promise<ReadonlySet<UsageProvider>> {
  if (read === undefined) return new Set(UsageProvider.options);
  try {
    const state = await read();
    // Nothing is read until the user answers the first-open prompt.
    if (state.status !== "ready" || !state.values.answered) return new Set();
    return allowedProviderSet(state.values);
  } catch {
    return new Set();
  }
}
