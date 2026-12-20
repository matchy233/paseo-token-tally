import { z } from "zod";

/** Providers whose banked rate-limit resets ("tickets") this daemon can read and redeem. */
export const ResetCreditProvider = z.enum(["claude", "codex"]);
export type ResetCreditProvider = z.infer<typeof ResetCreditProvider>;

/** One kind of banked reset, e.g. Claude's "Full reset", with how many are left. */
export const ResetCreditOption = z.object({
  /** What to redeem; null lets the provider pick its next credit. */
  creditId: z.string().min(1).nullable(),
  label: z.string().min(1),
  description: z.string(),
  availableCount: z.number().int().positive(),
  expiresAt: z.string().optional(),
});
export type ResetCreditOption = z.infer<typeof ResetCreditOption>;

/** The banked resets of one account a provider CLI is signed in to on this daemon. */
export const AccountResetCredits = z.object({
  provider: ResetCreditProvider,
  /** Matches the account label Paseo shows, e.g. "Claude (me@example.com)". */
  email: z.string().nullable(),
  availableCount: z.number().int().nonnegative(),
  options: z.array(ResetCreditOption),
});
export type AccountResetCredits = z.infer<typeof AccountResetCredits>;

export const ResetCreditOutcome = z.enum([
  "reset",
  "nothingToReset",
  "alreadyRedeemed",
  "noCredit",
]);
export type ResetCreditOutcome = z.infer<typeof ResetCreditOutcome>;

/** Paseo's own Claude usage source polls the same endpoint, and a 429 there lasts tens of minutes. */
export const RESET_CREDITS_FRESH_MS = 5 * 60_000;
