import type { ClaudeLoginLimits } from "../shared/claudeLimits.js";
import { knownProvider } from "./aggregate.js";
import { expiredTokenText } from "./limitsCopy.js";
import { reportEmail } from "./resetCredits.js";
import { loginReport, type ProviderUsage } from "./usageReports.js";

/**
 * Paseo's reports plus the Claude logins this plugin read itself. Paseo's report of an account
 * wins, unless it has no limits and this plugin's read does.
 */
export function withClaudeLogins(
  providers: readonly ProviderUsage[],
  logins: readonly ClaudeLoginLimits[],
  machine: string,
  now: number,
): ProviderUsage[] {
  const own = new Map(
    logins.map((login) => {
      const { error } = login;
      const text =
        error && typeof error !== "string" ? expiredTokenText({ machine, ...error }, now) : error;
      return [login.email.toLowerCase(), loginReport("claude", "Claude", login, text)];
    }),
  );
  const merged = providers.map((usage) => {
    const email = knownProvider(usage.providerId) === "claude" && reportEmail(usage);
    const mine = email && own.get(email);
    if (!email || !mine) return usage;
    own.delete(email);
    if (usage.windows.length > 0 || mine.windows.length === 0) {
      // Prefer our `.claude.json`-aware plan label when Paseo's report is missing or stale.
      return { ...usage, planLabel: mine.planLabel || usage.planLabel };
    }
    const { providerId, displayName, accountName, reportId, balances } = usage;
    return { ...mine, providerId, displayName, accountName, reportId, balances };
  });
  return [...merged, ...own.values()];
}
