import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";
import { AntigravityLoginLimits } from "./contracts/antigravityLimits.js";

export * from "./contracts/antigravityLimits.js";

export const listAntigravityLoginLimits = defineRpc({
  name: "limits.antigravity-logins",
  input: z.object({}),
  output: z.object({ accounts: z.array(AntigravityLoginLimits) }),
});
