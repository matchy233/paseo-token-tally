import { createHmac, randomBytes } from "node:crypto";

import type { ProviderConfigClient } from "../claudeHomes.js";
import {
  claudeRedemptionError,
  claudeUsageReader,
  readClaudeAccountsWithErrors,
  redeemListedClaudeResetCredit,
  type ClaudeCard,
  type ClaudeDeps,
  type ClaudeLogin,
} from "./claude.js";
import { readClaudeLimits } from "./claudeLimits.js";
import type { ResetCreditReader } from "./service.js";

/** Stable per login and grant so another client's refresh cannot redirect a confirmation. */
function creditCards() {
  const key = randomBytes(32);
  const cards = new Map<string, ClaudeCard>();

  function issue(read: Awaited<ReturnType<typeof readClaudeAccountsWithErrors>>) {
    const { listings, errors, notices } = read;
    // A failed request gives no new evidence. An empty or ambiguous list withdraws old choices.
    if (!errors.length || notices.length || read.accounts.length) cards.clear();
    const accounts = read.accounts.flatMap((account) => {
      const email = account.email?.toLowerCase() ?? null;
      const listed = listings.get(email);
      if (!listed) {
        if (account.availableCount > 0) {
          notices.push("Claude resets are unavailable because the login or organization could not be identified.");
        }
        return [];
      }
      const identity = [listed.login.configDir, listed.organization, listed.token, email];
      const options = account.options.map((option) => {
        const grantId = option.creditId;
        if (grantId === null) return option;
        const hmac = createHmac("sha256", key).update(JSON.stringify([...identity, grantId]));
        const creditId = hmac.digest("base64url");
        cards.set(creditId, { listed, grantId });
        return { ...option, creditId };
      });
      return { ...account, options };
    });
    return { accounts, errors, notices };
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
      const read = await readClaudeAccountsWithErrors(await logins(paseo), usage);
      return cards.issue(read);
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
