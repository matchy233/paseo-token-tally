import type { ClaudeLoginLimits } from "../shared/claudeLimits.js";
import { knownProvider } from "./aggregate.js";
import { accountEmail } from "./resetCredits.js";
import type { ProviderUsage } from "./usageReports.js";

function loginCard({ email, planLabel, fetchedAt, windows, error }: ClaudeLoginLimits) {
  return {
    providerId: "claude",
    displayName: `Claude (${email})`,
    sourceLabel: "Claude",
    status: windows.length === 0 && error ? "error" : "available",
    planLabel,
    fetchedAt,
    windows,
    error,
  } satisfies ProviderUsage;
}

/**
 * Paseo's reports plus the Claude logins this plugin read itself. Paseo's report of an account
 * wins, unless it has no limits and this plugin's read does.
 */
export function withClaudeLogins(
  providers: readonly ProviderUsage[],
  logins: readonly ClaudeLoginLimits[],
): ProviderUsage[] {
  const own = new Map(logins.map((login) => [login.email.toLowerCase(), loginCard(login)]));
  const merged = providers.map((usage) => {
    const email =
      knownProvider(usage.providerId) === "claude" ? accountEmail(usage.displayName) : undefined;
    const mine = email && own.get(email);
    if (!email || !mine) return usage;
    own.delete(email);
    if (usage.windows.length > 0 || mine.windows.length === 0) {
      // Prefer our `.claude.json`-aware plan label when Paseo's report is missing or stale.
      return mine.planLabel ? { ...usage, planLabel: mine.planLabel } : usage;
    }
    return {
      ...mine,
      providerId: usage.providerId,
      displayName: usage.displayName,
      ...(usage.balances?.length ? { balances: usage.balances } : {}),
    };
  });
  return [...merged, ...own.values()];
}
