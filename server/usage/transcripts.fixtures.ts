import { type TranscriptFormat, tokenTotals, type UsageRecord } from "./records.js";
import { readLine } from "./transcripts.js";

/** What a transcript of these entries reads as, after the lines that led to `state`. */
export function readLines<State>(
  format: TranscriptFormat<State>,
  lines: readonly unknown[],
  state = format.initial(),
) {
  const read = lines.map((line) =>
    readLine(format, typeof line === "string" ? line : JSON.stringify(line), state),
  );
  return {
    records: read.flatMap(({ records = [] }) => records),
    activities: read.flatMap(({ activities = [] }) => activities),
  };
}

/** Tokens of each kind: input, read from the cache, written to it, output, and reasoning in it. */
type Tokens = readonly [number, number, number, number, number];

export function usageRecord(
  [input, cached, created, output, reasoning]: Tokens,
  record: Omit<UsageRecord, "totals" | "speed" | "reportedCostUsd"> & Partial<UsageRecord>,
): UsageRecord {
  const counts = {
    uncachedInputTokens: input,
    cachedInputTokens: cached,
    cacheCreationTokens: created,
    outputTokens: output,
    reasoningTokens: reasoning,
  };
  const totals = tokenTotals((kind) => counts[kind]);
  return { reportedCostUsd: null, speed: "standard", ...record, totals };
}
