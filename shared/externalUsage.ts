// T3 Code's external usage providers (CLIProxyAPI hubs and HTTP quota sources), exposed from the
// plugin daemon to the Limits view.
import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

export const ExternalWindowKind = z.enum(["session", "weekly", "monthly", "other"]);
export type ExternalWindowKind = z.infer<typeof ExternalWindowKind>;

export const ExternalUsageWindow = z.object({
  id: z.string(),
  kind: ExternalWindowKind,
  label: z.string(),
  usedPercent: z.number().min(0).max(100),
  resetsAt: z.string().optional(),
  windowDurationMins: z.number().nonnegative().optional(),
});
export type ExternalUsageWindow = z.infer<typeof ExternalUsageWindow>;

export const ExternalResetCredits = z.object({
  availableCount: z.number().int().nonnegative(),
  nextCreditId: z.string().optional(),
  nextExpiresAt: z.string().optional(),
});
export type ExternalResetCredits = z.infer<typeof ExternalResetCredits>;

export const ExternalUsageAccount = z.object({
  /** Source-local account id; hub auth file id or provider account id. */
  id: z.string(),
  /** The Token Tally usage provider this account belongs to. */
  provider: z.string(),
  /** The raw hub driver/provider name, e.g. codex, claude, grok. */
  driver: z.string(),
  email: z.string().nullable().optional(),
  planLabel: z.string().nullable().optional(),
  workspaceId: z.string().nullable().optional(),
  /** Stable key for pooling the same account across machines and sources. */
  accountIdentity: z.string().optional(),
  checkedAt: z.string(),
  status: z.enum(["available", "unavailable", "error"]),
  windows: z.array(ExternalUsageWindow),
  error: z.string().nullable().optional(),
  resetCredits: ExternalResetCredits.optional(),
  models: z.array(z.string()).optional(),
});
export type ExternalUsageAccount = z.infer<typeof ExternalUsageAccount>;

export const HttpQuotaWindow = z.object({
  id: z.string(),
  kind: ExternalWindowKind,
  label: z.string(),
  usedPercent: z.number().min(0).max(100),
  resetsAt: z.string().optional(),
});
export type HttpQuotaWindow = z.infer<typeof HttpQuotaWindow>;

export const HttpQuotaAccount = z.object({
  id: z.string(),
  label: z.string(),
  providerInstanceId: z.string().optional(),
  windows: z.array(HttpQuotaWindow),
});
export type HttpQuotaAccount = z.infer<typeof HttpQuotaAccount>;

export const ExternalUsageSource = z.object({
  id: z.string(),
  kind: z.enum(["cliproxy", "http"]),
  label: z.string(),
  checkedAt: z.string(),
  error: z.string().nullable().optional(),
  unreadProviders: z.array(z.string()).optional(),
  accounts: z.array(ExternalUsageAccount),
  quotaAccounts: z.array(HttpQuotaAccount).optional(),
});
export type ExternalUsageSource = z.infer<typeof ExternalUsageSource>;

export const ExternalUsageSnapshot = z.object({
  sources: z.array(ExternalUsageSource),
});
export type ExternalUsageSnapshot = z.infer<typeof ExternalUsageSnapshot>;

export const listExternalUsage = defineRpc({
  name: "usage.external",
  input: z.object({ refresh: z.boolean().optional() }),
  output: ExternalUsageSnapshot,
});
