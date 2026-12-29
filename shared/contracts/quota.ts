import { z } from "zod";
import { QuotaProvider } from "./provider.js";

export { QuotaProvider };

export const QuotaSnapshotSource = z.enum(["passive", "paseo", "cli", "oauth", "hub"]);
export type QuotaSnapshotSource = z.infer<typeof QuotaSnapshotSource>;

export const QuotaResetReason = z.enum(["scheduled", "credit_redeemed", "rebound"]);
export type QuotaResetReason = z.infer<typeof QuotaResetReason>;

export const QuotaSnapshotInput = z.object({
  provider: QuotaProvider,
  accountKey: z.string().min(1),
  accountLabel: z.string().nullable().optional(),
  planLabel: z.string().nullable().optional(),
  windowId: z.string().min(1),
  windowLabel: z.string().min(1),
  durationSeconds: z.number().int().positive().nullable().optional(),
  capturedAtMs: z.number().int().nonnegative(),
  usedPct: z.number().min(0).max(100),
  remainingPct: z.number().min(0).max(100),
  resetsAtMs: z.number().int().nonnegative().nullable(),
  source: QuotaSnapshotSource,
});
export type QuotaSnapshotInput = z.infer<typeof QuotaSnapshotInput>;

export const QuotaResetEvent = z.object({
  provider: QuotaProvider,
  accountKey: z.string(),
  windowId: z.string(),
  detectedAtMs: z.number().int().nonnegative(),
  previousResetsAtMs: z.number().int().nonnegative().nullable(),
  newResetsAtMs: z.number().int().nonnegative().nullable(),
  beforeRemainingPct: z.number().min(0).max(100),
  afterRemainingPct: z.number().min(0).max(100),
  reason: QuotaResetReason,
});
export type QuotaResetEvent = z.infer<typeof QuotaResetEvent>;

export const QuotaBarPoint = z.object({
  bucketStartMs: z.number().int().nonnegative(),
  bucketEndMs: z.number().int().nonnegative(),
  /** Remaining allowance percentage (0-100), or null when no snapshot was captured in this bucket. */
  remainingPct: z.number().min(0).max(100).nullable(),
  minRemainingPct: z.number().min(0).max(100).nullable(),
  maxRemainingPct: z.number().min(0).max(100).nullable(),
  sampleCount: z.number().int().nonnegative(),
  hasReset: z.boolean(),
  resetReasons: z.array(QuotaResetReason),
});
export type QuotaBarPoint = z.infer<typeof QuotaBarPoint>;

export const QuotaWindowSeries = z.object({
  provider: QuotaProvider,
  accountKey: z.string(),
  accountLabel: z.string(),
  planLabel: z.string().nullable(),
  windowId: z.string(),
  windowLabel: z.string(),
  durationSeconds: z.number().int().positive().nullable(),
  currentRemainingPct: z.number().min(0).max(100).nullable(),
  historyThroughMs: z.number().int().nonnegative().nullable(),
  mostRecentResetAtMs: z.number().int().nonnegative().nullable(),
  mostRecentResetReason: QuotaResetReason.nullable(),
  /** True when `mostRecentResetAtMs` was directly observed from snapshots; false when inferred from `nextResetAtMs - durationSeconds`. */
  mostRecentResetObserved: z.boolean(),
  nextResetAtMs: z.number().int().nonnegative().nullable(),
  bars: z.array(QuotaBarPoint),
  resets: z.array(QuotaResetEvent),
});
export type QuotaWindowSeries = z.infer<typeof QuotaWindowSeries>;

export const QuotaHistoryInput = z.object({
  days: z.number().int().min(1).max(90).default(30),
  bucketHours: z.number().int().min(1).max(24).optional(),
  bucketMinutes: z.number().int().min(5).max(1440).optional(),
  provider: QuotaProvider.optional(),
});
export type QuotaHistoryInput = z.input<typeof QuotaHistoryInput>;

export const QuotaHistoryOutput = z.object({
  generatedAt: z.string(),
  days: z.number().int().positive(),
  bucketHours: z.number().int().positive(),
  bucketMinutes: z.number().int().positive().optional(),
  passiveScanPending: z.boolean().optional(),
  /** Lower bound from Codex directories and retained account identities, across all windows. */
  codexAccountCount: z.number().int().positive().optional(),
  series: z.array(QuotaWindowSeries),
});
export type QuotaHistoryOutput = z.infer<typeof QuotaHistoryOutput>;
