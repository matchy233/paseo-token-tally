import { z } from "zod";
import { ActivityBucket } from "./activity.js";
import { UsageProvider } from "./provider.js";

export { UsageProvider };

export const UsageResolution = z.enum(["day", "hour"]);
export type UsageResolution = z.infer<typeof UsageResolution>;

const Count = z.number().int().nonnegative();
const Usd = z.number().nonnegative();

/** Input total = uncached + cache read + cache write. Reasoning is already inside output. */
export const TokenTotals = z.object({
  uncachedInputTokens: Count,
  cachedInputTokens: Count,
  cacheCreationTokens: Count,
  outputTokens: Count,
  reasoningTokens: Count,
});
export type TokenTotals = z.infer<typeof TokenTotals>;

export const CategoryCost = z.object({
  input: Usd,
  cacheRead: Usd,
  cacheWrite: Usd,
  output: Usd,
});
export type CategoryCost = z.infer<typeof CategoryCost>;

/**
 * Usage of one model from one provider inside one time bucket.
 * `bucket` is the local day `YYYY-MM-DD` or local hour `YYYY-MM-DDTHH` in the requested time zone.
 */
export const UsageBucket = z.object({
  bucket: z.string().regex(/^\d{4}-\d{2}-\d{2}(T\d{2})?$/),
  provider: UsageProvider,
  model: z.string().min(1),
  project: z.string().nullable().optional(),
  agent: z.string().nullable().optional(),
  totals: TokenTotals,
  costUsd: Usd,
  categoryCostUsd: CategoryCost,
  /** What the cached input would have cost at the uncached input price, minus what it did cost. */
  cacheSavingsUsd: Usd,
  /**
   * Of `totals.cachedInputTokens`, those whose cache-read price is known, so `cacheSavingsUsd`
   * covers only these. Absent from older servers, whose savings counted every cached token.
   */
  pricedCachedInputTokens: Count.optional(),
  /** Cost of fast-mode requests, inside `costUsd`; absent when zero or from older servers. */
  fastCostUsd: Usd.optional(),
  /** Cost of ultrafast requests, inside `costUsd`; absent when zero or from older servers. */
  ultrafastCostUsd: Usd.optional(),
  /**
   * What fast and ultrafast requests cost over the standard rate, inside `costUsd`. Not floored at
   * zero: a speed tier priced under standard gives a negative premium.
   */
  speedPremiumUsd: z.number().optional(),
  records: Count,
  /** Records whose model has no known price; their cost counts as 0. */
  unpricedRecords: Count,
  /** Tokens of those records alone; absent from older servers. */
  unpricedTokens: Count.optional(),
});
export type UsageBucket = z.infer<typeof UsageBucket>;

export const ProviderSource = z.object({
  provider: UsageProvider,
  status: z.enum(["ok", "missing", "failed"]),
  /** Distinct sessions with at least one record inside the window. */
  sessions: Count,
  scannedFiles: Count,
  message: z.string().nullable(),
  /** Hash of the store's first session file names; equal values mean the same transcript store. */
  storeId: z.string().optional(),
});
export type ProviderSource = z.infer<typeof ProviderSource>;

export const PricingInfo = z.object({
  status: z.enum(["fresh", "cached", "unavailable"]),
  fetchedAt: z.string().nullable(),
  knownModels: Count,
  /** Custom prices in force on this machine; absent from older servers. */
  overrides: Count.optional(),
  /** Model mappings in force; chains that loop are not counted. Absent from older servers. */
  aliases: Count.optional(),
  /** Why this machine's custom prices and mappings were ignored. */
  overridesError: z.string().optional(),
});

export const UsageSummaryInput = z.object({
  /** Inclusive ISO instant. */
  since: z.string().datetime({ offset: true }),
  /** Exclusive ISO instant. */
  until: z.string().datetime({ offset: true }),
  resolution: UsageResolution,
  /** IANA zone used to cut buckets, e.g. "Asia/Shanghai". */
  timeZone: z.string().min(1),
  /** Ignore the scan cache and re-read every transcript. */
  refresh: z.boolean().optional(),
  /** Also list each counted session and the buckets it has records in. */
  sessionPresence: z.boolean().optional(),
});
export type UsageSummaryInput = z.infer<typeof UsageSummaryInput>;

export const UsageProject = z.object({
  name: z.string(),
  root: z.string().nullable(),
  remote: z.string().nullable(),
  /**
   * Distinct sessions with a record inside the time window. Follows the window only, not the
   * provider or model filters. Absent from older servers.
   */
  sessions: Count.optional(),
});

export const UsageAgent = z.object({
  title: z.string().nullable(),
  provider: z.string(),
  project: z.string().nullable(),
  workspace: z.string().nullable(),
  parentId: z.string().nullable(),
  archived: z.boolean(),
  /** Distinct sessions with a record inside the time window; follows the window only. */
  sessions: Count.optional(),
  /**
   * Of `sessions`, those that reached this agent through a parent session, not by a direct
   * match, such as Codex child threads. Claude subagents share their parent's session id and
   * are not counted here. Follows the window only.
   */
  childSessions: Count.optional(),
});

const PresenceAttribution = z
  .object({
    project: z.string().nullable(),
    agent: z.string().nullable(),
    inherited: z.boolean(),
  })
  .nullable();

export const SessionPresence = z.object({
  provider: UsageProvider,
  sessionId: z.string(),
  /** Buckets holding at least one counted record of this session, ascending. */
  buckets: z.array(z.string()),
  /** Tokens counted in each of `buckets`, in the same order. Absent from older servers. */
  tokens: z.array(Count).optional(),
  /** Epoch ms of the earliest record in each of `buckets`, in the same order. Absent from older servers. */
  firstAtMs: z.array(Count).optional(),
  /** Null when the session counts toward its provider only, not toward projects or agents. */
  attribution: PresenceAttribution,
});
export type SessionPresence = z.infer<typeof SessionPresence>;

/** The tool calls of one session, listed as `SessionPresence` lists its usage. */
export const ToolPresence = z.object({
  provider: UsageProvider,
  sessionId: z.string(),
  buckets: z.array(z.string()),
  /** Calls counted in each of `buckets`, in the same order. */
  calls: z.array(Count),
  /**
   * Errors, milliseconds and estimated output tokens of those calls, added up: more in the copy
   * of a session that goes on to a call's result.
   */
  results: z.array(Count),
  /** Epoch ms of the earliest call in each of `buckets`, in the same order. */
  firstAtMs: z.array(Count),
  attribution: PresenceAttribution,
});
export type ToolPresence = z.infer<typeof ToolPresence>;

export const UsageSummary = z.object({
  readAt: z.string(),
  resolution: UsageResolution,
  timeZone: z.string(),
  buckets: z.array(UsageBucket),
  /** Tool, MCP, skill, and subagent counts inside the window; absent from older servers. */
  activityBuckets: z.array(ActivityBucket).optional(),
  projects: z.record(z.string(), UsageProject).optional(),
  agents: z.record(z.string(), UsageAgent).optional(),
  /** Distinct sessions inside the window that belong to no Paseo agent. Follows the window only. */
  outsideSessions: Count.optional(),
  /** Present only when the input asked for `sessionPresence`. */
  sessionPresence: z.array(SessionPresence).optional(),
  /**
   * The sessions behind `activityBuckets`; one that only called tools is in no session count.
   * Present only when the input asked for `sessionPresence`.
   */
  toolPresence: z.array(ToolPresence).optional(),
  sources: z.array(ProviderSource),
  pricing: PricingInfo,
  scanDurationMs: Count,
});
export type UsageSummary = z.infer<typeof UsageSummary>;
