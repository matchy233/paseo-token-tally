import type { ClaudeLoginLimits } from "../shared/claudeLimits.js";
import { knownProvider } from "./aggregate.js";
import { accountEmail } from "./resetCredits.js";
import type { ProviderUsage } from "./usageReports.js";

/** Cards for the logins this plugin read itself; Paseo's report of an account always wins. */
export function claudeLoginCards(
  providers: readonly ProviderUsage[],
  logins: readonly ClaudeLoginLimits[],
): ProviderUsage[] {
  const reported = new Set(
    providers
      .filter((usage) => knownProvider(usage.providerId) === "claude")
      .map((usage) => accountEmail(usage.displayName)),
  );
  return logins
    .filter((login) => !reported.has(login.email.toLowerCase()))
    .map(({ email, planLabel, fetchedAt, windows, error }) => ({
      providerId: "claude",
      displayName: `Claude (${email})`,
      sourceLabel: "Claude",
      status: windows.length === 0 && error ? "error" : "available",
      planLabel,
      fetchedAt,
      windows,
      error,
    }));
}
