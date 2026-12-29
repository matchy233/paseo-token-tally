import type { ProviderConfigClient } from "../claudeHomes.js";
import {
  claudeRedemptionError,
  claudeUsageReader,
  readClaudeAccountsWithErrors,
  redeemListedClaudeResetCredit,
  type ClaudeDeps,
  type ClaudeListing,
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
  let listed: ReadonlyMap<string | null, ClaudeListing> = new Map();
  const resetCredits: ResetCreditReader = {
    read: async (paseo) => {
      const { listings, ...result } = await readClaudeAccountsWithErrors(await logins(paseo), usage);
      listed = listings;
      return result;
    },
    use: async (email, creditId, requestId, paseo) => {
      if (!creditId) throw new Error("Claude needs a reset credit to redeem.");
      try {
        const input = { email, grantId: creditId, requestId };
        return await redeemListedClaudeResetCredit(listed, await logins(paseo), deps, input);
      } catch (error) {
        throw claudeRedemptionError(error, console.warn);
      } finally {
        usage.expire();
      }
    },
  };
  return {
    resetCredits,
    limits: async (paseo?: ProviderConfigClient) => ({
      accounts: await readClaudeLimits(await logins(paseo), usage),
    }),
  };
}
