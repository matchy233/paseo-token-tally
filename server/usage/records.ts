// Ported from T3 Code (MIT, Copyright (c) 2026 T3 Tools Inc.)
// Source: packages/provider-core/src/server/usage.ts
import type { TokenTotals, UsageProvider } from "../../shared/contracts/usage.js";
import type { Fields } from "../json.js";
import type { ActivityRecord } from "./activity.js";

export { totalTokens } from "../../shared/tokenTotals.js";

/** Scan caches save a speed as its place in this list. */
export const SPEEDS = ["standard", "fast", "ultrafast"] as const;
export type UsageSpeed = (typeof SPEEDS)[number];

/** One dated line of a session, whatever it counts. */
export interface DatedRecord {
  readonly provider: UsageProvider;
  readonly timestampMs: number;
  readonly sessionId: string;
  /** The working directory the session ran in, when the transcript names it. */
  readonly cwd?: string;
  /** The session this one was spawned or forked from, when the transcript names it. */
  readonly parentSessionId?: string;
  /** Copies of one event share this key; each key counts once. */
  readonly dedupeKey: string | null;
}

/** One billed request read from a transcript. */
export interface UsageRecord extends DatedRecord {
  readonly model: string;
  /** The rate-table name when it differs from `model`. */
  readonly rateModel?: string;
  readonly totals: TokenTotals;
  /** The part of `totals.cacheCreationTokens` written with a 1-hour TTL. */
  readonly cacheCreation1hTokens?: number;
  readonly reportedCostUsd: number | null;
  readonly speed: UsageSpeed;
  /** Underlying model requests summed into a turn summary, when more than one. */
  readonly modelCalls?: number;
}

/** Cached and fresh totals must keep one key order: `tally.ts` compares their JSON. */
export const tokenTotals = (count: (field: keyof TokenTotals) => number): TokenTotals => ({
  uncachedInputTokens: count("uncachedInputTokens"),
  cachedInputTokens: count("cachedInputTokens"),
  cacheCreationTokens: count("cacheCreationTokens"),
  outputTokens: count("outputTokens"),
  reasoningTokens: count("reasoningTokens"),
});

export function tokenCount(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.trunc(value) : 0;
}

/** Totals of counters whose input includes cache reads and writes, and whose output includes reasoning. */
export function inclusiveTotals(
  input: unknown,
  cached: unknown,
  created: unknown,
  output: unknown,
  reasoning: unknown,
): TokenTotals {
  const cachedInputTokens = tokenCount(cached);
  const cacheCreationTokens = tokenCount(created);
  const outputTokens = tokenCount(output);
  return {
    uncachedInputTokens: Math.max(0, tokenCount(input) - cachedInputTokens - cacheCreationTokens),
    cachedInputTokens,
    cacheCreationTokens,
    outputTokens,
    reasoningTokens: Math.min(outputTokens, tokenCount(reasoning)),
  };
}

export function parseTimestampMs(value: unknown): number | null {
  if (typeof value !== "string") return null;
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? null : parsed;
}

export interface LineRecords<Row = UsageRecord> {
  readonly records?: readonly Row[];
  readonly activities?: readonly ActivityRecord[];
}

/** How one provider's JSONL transcripts turn into records. */
export interface TranscriptFormat<State = unknown, Row = UsageRecord> {
  readonly provider: UsageProvider;
  /** ASCII only; a line without a match is skipped without parsing. */
  readonly marker: RegExp;
  /** What earlier lines tell about later ones. */
  readonly initial: () => State;
  /** Rejects a saved state that does not have this format's shape. */
  readonly isState: (value: unknown) => value is State;
  parse(entry: Fields, state: State, filePath: string): LineRecords<Row>;
  /** Timestamps of malformed records the parser skipped. */
  readMalformedRecords?(state: State): readonly number[];
  /** Only files with this name carry usage; every `.jsonl` is read when absent. */
  readonly fileName?: string;
  /** A session's records can appear in more than one file. */
  readonly sharedSessionsAcrossFiles?: true;
}

/** For formats whose lines stand alone. */
export const STATELESS = {
  initial: () => null,
  isState: (value: unknown): value is null => value === null,
};
