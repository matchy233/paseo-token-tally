import { defineRpc } from "@getpaseo/plugin";
import { UsageSummary, UsageSummaryInput } from "./contracts/usage.js";

export * from "./contracts/usage.js";

export const getUsageSummary = defineRpc({
  name: "usage.summary",
  input: UsageSummaryInput,
  output: UsageSummary,
});
