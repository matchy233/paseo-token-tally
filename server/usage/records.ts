// Ported from T3 Code (MIT, Copyright (c) 2026 T3 Tools Inc.)
// Source: packages/provider-core/src/server/usage.ts
import type { TokenTotals, UsageProvider } from "../../shared/contracts/usage.js";
import type { ActivityRecord } from "./activity.js";

export type UsageSpeed = "standard" | "fast" | "ultrafast";

/** One billed request read from a transcript. */
export interface UsageRecord {
  readonly provider: UsageProvider;
  readonly timestampMs: number;
  readonly model: string;
  /** The rate-table name when it differs from `model`. */
  readonly rateModel?: string;
  readonly sessionId: string;
  /** The working directory the session ran in, when the transcript names it. */
  readonly cwd?: string;
  /** The session this one was spawned or forked from, when the transcript names it. */
  readonly parentSessionId?: string;
  readonly totals: TokenTotals;
  /** The part of `totals.cacheCreationTokens` written with a 1-hour TTL. */
  readonly cacheCreation1hTokens?: number;
  readonly reportedCostUsd: number | null;
  readonly speed: UsageSpeed;
  /** Underlying model requests summed into a turn summary, when more than one. */
  readonly modelCalls?: number;
  /** Copies of one billed message share this key; each key counts once. */
  readonly dedupeKey: string | null;
}

export const EMPTY_TOTALS: TokenTotals = {
  uncachedInputTokens: 0,
  cachedInputTokens: 0,
  cacheCreationTokens: 0,
  outputTokens: 0,
  reasoningTokens: 0,
};

export function totalTokens(totals: TokenTotals): number {
  // reasoningTokens is a subset of outputTokens and must not be added again.
  return (
    totals.uncachedInputTokens +
    totals.cachedInputTokens +
    totals.cacheCreationTokens +
    totals.outputTokens
  );
}

export function tokenCount(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.trunc(value) : 0;
}

export function parseTimestampMs(value: unknown): number | null {
  if (typeof value !== "string") return null;
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? null : parsed;
}

export const optional = (value: unknown, check: (value: unknown) => boolean) =>
  value === undefined || check(value);

export const nonEmptyString = (value: unknown): string | undefined =>
  typeof value === "string" && value.length > 0 ? value : undefined;

/** The record fields for where a session ran, leaving out the ones that are unknown. */
export function originFields(
  cwd: string | undefined,
  parentSessionId?: string,
): Pick<UsageRecord, "cwd" | "parentSessionId"> {
  return {
    ...(cwd === undefined ? {} : { cwd }),
    ...(parentSessionId === undefined ? {} : { parentSessionId }),
  };
}

export function asObject(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/** How one provider's JSONL transcripts turn into records. */
export interface TranscriptFormat<State> {
  readonly provider: UsageProvider;
  /** ASCII markers; a line without any of them is skipped without parsing. */
  readonly usageMarkers: readonly [string, ...string[]];
  parseLine(line: string, state: State): readonly UsageRecord[];
  /** Optional ASCII markers for non-token activity lines (tool calls, MCP, skills, subagents). */
  readonly activityMarkers?: readonly string[];
  /** Extracts tool, MCP, skill, or subagent activity from a transcript line. */
  parseActivityLine?(line: string, state: State, filePath?: string): readonly ActivityRecord[];
  /** Present for formats whose records depend on earlier lines. */
  readonly state?: {
    readonly initial: () => State;
    /** Rejects a saved state that does not have this format's shape. */
    readonly isValid: (value: unknown) => value is State;
  };
  /** Timestamps of malformed records the parser skipped. */
  readMalformedRecords?(state: State): readonly number[];
  /** Only files with this name carry usage; every `.jsonl` is read when absent. */
  readonly fileName?: string;
  /** A session's records can appear in more than one file. */
  readonly sharedSessionsAcrossFiles?: true;
}
