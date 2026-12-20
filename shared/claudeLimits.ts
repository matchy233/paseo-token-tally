import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";
import { ClaudeLoginLimits } from "./contracts/claudeLimits.js";

export * from "./contracts/claudeLimits.js";

export const listClaudeLoginLimits = defineRpc({
  name: "limits.claude-logins",
  input: z.object({}),
  output: z.object({ accounts: z.array(ClaudeLoginLimits) }),
});
