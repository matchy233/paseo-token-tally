import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";
import { AntigravityLoginLimits } from "./contracts/antigravityLimits.js";

export * from "./contracts/antigravityLimits.js";

export const listAntigravityLoginLimits = defineRpc({
  name: "limits.antigravity-logins",
  // A single unnamed report maps to the default login. Only a page refresh omits email.
  input: z.object({ email: z.string().trim().min(1).nullable().optional() }),
  output: z.object({ accounts: z.array(AntigravityLoginLimits) }),
});
