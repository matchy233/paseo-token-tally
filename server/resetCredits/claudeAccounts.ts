import { createHmac, randomBytes } from "node:crypto";

import type { AccountResetCredits } from "../../shared/contracts/resetCredits.js";
import type { ProviderConfigClient } from "../claudeHomes.js";
import {
  claudeRedemptionError,
  claudeUsageReader,
  readClaudeAccountsWithErrors,
  redeemListedClaudeResetCredit,
  type ClaudeCard,
  type ClaudeDeps,
  type ClaudeListing,
  type ClaudeLogin,
} from "./claude.js";
import { readClaudeLimits } from "./claudeLimits.js";
import type { ResetCreditReader } from "./service.js";

/**
 * Gives each listed credit an id that only its login, organization, token and grant produce, so a
 * client holding an older list cannot spend for whoever is listed now. Cards are never dropped: a
 * later or failed read must not void one whose login is unchanged, and `use` checks the login.
 */
function creditCards() {
  const key = randomBytes(32);
  const cards = new Map<string, ClaudeCard>();

  function issue(
    accounts: readonly AccountResetCredits[],
    listings: ReadonlyMap<string | null, ClaudeListing>,
  ): AccountResetCredits[] {
    return accounts.map((account) => {
      const email = account.email?.toLowerCase() ?? null;
      const listed = listings.get(email);
      const identity = [listed?.login.configDir, listed?.organization, listed?.token, email];
      const options = account.options.map((option) => {
        const grantId = option.creditId;
        if (grantId === null) return option;
        const hmac = createHmac("sha256", key).update(JSON.stringify([...identity, grantId]));
        const creditId = hmac.digest("base64url");
        if (listed) cards.set(creditId, { listed, grantId });
        return { ...option, creditId };
      });
      return { ...account, options };
    });
  }

  return { issue, find: (creditId: string) => cards.get(creditId) };
}

/** The Claude logins' reset credits and limits, answered from the same usage requests. */
export function createClaudeAccounts(
  deps: ClaudeDeps,
  logins: (paseo?: ProviderConfigClient) => Promise<ClaudeLogin[]>,
) {
  const usage = claudeUsageReader(deps);
  const cards = creditCards();
  const resetCredits: ResetCreditReader = {
    read: async (paseo) => {
      const { listings, accounts, ...rest } = await readClaudeAccountsWithErrors(
        await logins(paseo),
        usage,
      );
      return { ...rest, accounts: cards.issue(accounts, listings) };
    },
    use: async (email, creditId, requestId, paseo) => {
      if (!creditId) throw new Error("Claude needs a reset credit to redeem.");
      try {
        const input = { email, requestId };
        const card = cards.find(creditId);
        return await redeemListedClaudeResetCredit(card, await logins(paseo), deps, input);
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
