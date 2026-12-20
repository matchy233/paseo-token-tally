// Ported from T3 Code (MIT, Copyright (c) 2026 T3 Tools Inc.)
// Pure settings schemas and types with zero runtime plugin-framework dependency.
import { z } from "zod";

const TokenPrice = z.number().finite().nonnegative();
const ModelId = z.string().trim().min(1);

/** USD per million tokens. Omitted cache rates use the input rate. */
export const ModelPriceOverride = z.object({
  inputCostPerMillionTokens: TokenPrice,
  outputCostPerMillionTokens: TokenPrice,
  cacheReadCostPerMillionTokens: TokenPrice.optional(),
  cacheWriteCostPerMillionTokens: TokenPrice.optional(),
});
export type ModelPriceOverride = z.infer<typeof ModelPriceOverride>;

export const PriceSettings = z.object({
  /** Exact model IDs, applied to past and future usage on this machine. */
  priceOverrides: z.record(ModelId, ModelPriceOverride).default({}),
  /** Model ID to the model its usage counts as; the mapped model is priced and reported as its target. */
  modelAliases: z.record(ModelId, ModelId).default({}),
});
export type PriceSettings = z.infer<typeof PriceSettings>;

export const DEFAULT_RETENTION_DAYS = 90;

export const HistorySettings = z.object({
  /** Days of saved transcript parses to keep; `null` keeps them all. */
  retentionDays: z.number().int().min(1).nullable().default(DEFAULT_RETENTION_DAYS),
});
export type HistorySettings = z.infer<typeof HistorySettings>;

export const DEFAULT_LIMITS_SETTINGS = {
  piBalances: false,
  claudeExtraLogins: true,
  antigravityExtraLogins: true,
  codexResetCredits: true,
  quotaHistoryEnabled: true,
  passiveCodexScan: true,
} as const;

export const LimitsSettings = z.object({
  /** Register Pi API-key balance source (DeepSeek / Moonshot from ~/.pi/agent/auth.json). */
  piBalances: z.boolean().default(DEFAULT_LIMITS_SETTINGS.piBalances),
  /** Probe extra Claude config directories / ZeroSub accounts beyond Paseo's built-in source. */
  claudeExtraLogins: z.boolean().default(DEFAULT_LIMITS_SETTINGS.claudeExtraLogins),
  /** Probe extra Antigravity --gemini_dir profiles via `agy usage --json`. */
  antigravityExtraLogins: z.boolean().default(DEFAULT_LIMITS_SETTINGS.antigravityExtraLogins),
  /** Query banked Codex reset credits via `codex app-server`. */
  codexResetCredits: z.boolean().default(DEFAULT_LIMITS_SETTINGS.codexResetCredits),
  /** Record local SQLite quota history snapshots and passive turn updates. */
  quotaHistoryEnabled: z.boolean().default(DEFAULT_LIMITS_SETTINGS.quotaHistoryEnabled),
  /** Backfill Codex quota history from local ~/.codex/sessions rollout logs. */
  passiveCodexScan: z.boolean().default(DEFAULT_LIMITS_SETTINGS.passiveCodexScan),
});
export type LimitsSettings = z.infer<typeof LimitsSettings>;
