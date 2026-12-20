import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";
import {
  QuotaHistoryInput,
  QuotaHistoryOutput,
  QuotaSnapshotInput,
} from "./contracts/quota.js";
import { UsageProvider } from "./contracts/usage.js";

export * from "./contracts/quota.js";

export const recordQuotaSnapshots = defineRpc({
  name: "quota.record-snapshots",
  input: z.object({
    snapshots: z.array(QuotaSnapshotInput),
    creditRedeemed: z
      .object({
        provider: UsageProvider,
        accountKey: z.string().min(1),
        atMs: z.number().int().nonnegative(),
      })
      .optional(),
  }),
  output: z.object({
    recorded: z.number().int().nonnegative(),
    resetsDetected: z.number().int().nonnegative(),
  }),
});

export const getQuotaHistory = defineRpc({
  name: "quota.history",
  input: QuotaHistoryInput,
  output: QuotaHistoryOutput,
});
