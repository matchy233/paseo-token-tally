import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";
import { UsageProvider } from "./usage.js";

/** The data stored on a plugin timeline row appended by `/usage-limits`. */
export const UsageLimitsRowData = z.object({
  provider: UsageProvider.nullable(),
  model: z.string().nullable(),
  requestedAt: z.string(),
});
export type UsageLimitsRowData = z.infer<typeof UsageLimitsRowData>;

export const USAGE_LIMITS_ROW_KIND = "usage-limits";
export const USAGE_LIMITS_ROW_VERSION = 1;

export const appendUsageLimitsRow = defineRpc({
  name: "usage.limits-row",
  input: z.object({
    agentId: z.string().min(1),
    provider: UsageProvider.nullable(),
    model: z.string().nullable(),
  }),
  output: z.object({
    status: z.enum(["appended", "needsAccess"]),
    id: z.string().optional(),
  }),
});
