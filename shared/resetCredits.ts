import { defineRpc } from "@getpaseo/plugin";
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
  /** Present for credits redeemed through a configured CLIProxyAPI hub. */
  sourceId: z.string().min(1).optional(),
  accountId: z.string().min(1).optional(),
});
export type AccountResetCredits = z.infer<typeof AccountResetCredits>;

export const listResetCredits = defineRpc({
  name: "reset-credits.list",
  input: z.object({}),
  /** `errors` names each provider whose read failed; its last good answer stays in `accounts`. */
  output: z.object({ accounts: z.array(AccountResetCredits), errors: z.array(z.string()) }),
});

export const ResetCreditOutcome = z.enum([
  "reset",
  "nothingToReset",
  "alreadyRedeemed",
  "noCredit",
]);
export type ResetCreditOutcome = z.infer<typeof ResetCreditOutcome>;

export const redeemResetCredit = defineRpc({
  name: "reset-credits.use",
  input: z.object({
    provider: ResetCreditProvider,
    /** The account to spend from, as listed in `AccountResetCredits.email`. */
    email: z.string().nullable(),
    creditId: z.string().min(1).nullable(),
    /** Idempotency key for one redemption attempt: reuse it when retrying that attempt. */
    requestId: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/),
    /** Set for credits redeemed through a configured CLIProxyAPI hub. */
    sourceId: z.string().min(1).optional(),
    accountId: z.string().min(1).optional(),
  }),
  output: z.object({ outcome: ResetCreditOutcome }),
});
