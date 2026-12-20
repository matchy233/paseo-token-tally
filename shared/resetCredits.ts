import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";
import {
  AccountResetCredits,
  ResetCreditOutcome,
  ResetCreditProvider,
} from "./contracts/resetCredits.js";

export * from "./contracts/resetCredits.js";

export const listResetCredits = defineRpc({
  name: "reset-credits.list",
  input: z.object({}),
  /** `errors` names each provider whose read failed; its last good answer stays in `accounts`. */
  output: z.object({ accounts: z.array(AccountResetCredits), errors: z.array(z.string()) }),
});

export const redeemResetCredit = defineRpc({
  name: "reset-credits.use",
  input: z.object({
    provider: ResetCreditProvider,
    /** The account to spend from, as listed in `AccountResetCredits.email`. */
    email: z.string().nullable(),
    creditId: z.string().min(1).nullable(),
    /** Idempotency key for one redemption attempt: reuse it when retrying that attempt. */
    requestId: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/),
  }),
  output: z.object({ outcome: ResetCreditOutcome }),
});
