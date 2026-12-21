import type { ProviderConfigClient } from "../claudeHomes.js";
import {
  claudeUsageReader,
  readClaudeAccountsWithErrors,
  redeemClaudeResetCreditFor,
  type ClaudeDeps,
  type ClaudeLogin,
} from "./claude.js";
import { readClaudeLimits } from "./claudeLimits.js";
import type { ResetCreditReader } from "./service.js";

/** The Claude logins' reset credits and limits, answered from the same usage requests. */
export function createClaudeAccounts(
  deps: ClaudeDeps,
  logins: (paseo?: ProviderConfigClient) => Promise<ClaudeLogin[]>,
) {
  const usage = claudeUsageReader(deps);
  const resetCredits: ResetCreditReader = {
    read: async (paseo) => readClaudeAccountsWithErrors(await logins(paseo), usage),
    use: async (email, creditId, requestId, paseo) => {
      if (!creditId) throw new Error("Claude needs a reset credit to redeem.");
      return redeemClaudeResetCreditFor(await logins(paseo), deps, {
        email,
        grantId: creditId,
        requestId,
      }).finally(usage.expire);
    },
  };
  return {
    resetCredits,
    limits: async (paseo?: ProviderConfigClient) => ({
      accounts: await readClaudeLimits(await logins(paseo), usage),
    }),
  };
}
