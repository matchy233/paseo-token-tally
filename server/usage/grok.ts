// Ported from T3 Code (MIT, Copyright (c) 2026 T3 Tools Inc.)
// Source: packages/provider-grok/src/server/usage.ts
import * as NodePath from "node:path";

import type { TokenTotals } from "../../shared/contracts/usage.js";
import {
  asObject,
  tokenCount,
  totalTokens,
  type TranscriptFormat,
  type UsageRecord,
} from "./records.js";

const COST_USD_TICKS_PER_DOLLAR = 10_000_000_000;

function ticksToUsd(ticks: unknown): number | null {
  if (typeof ticks !== "number" || !Number.isFinite(ticks) || ticks < 0) return null;
  return ticks / COST_USD_TICKS_PER_DOLLAR;
}

interface GrokTotals {
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cachedReadTokens: number;
  readonly cacheCreationTokens: number;
  readonly reasoningTokens: number;
  readonly modelCalls: number;
  readonly costUsdTicks: number | null;
}

function readTotals(value: unknown): GrokTotals | null {
  const record = asObject(value);
  if (record === null) return null;
  const ticks = record["costUsdTicks"];
  return {
    inputTokens: tokenCount(record["inputTokens"]),
    outputTokens: tokenCount(record["outputTokens"]),
    cachedReadTokens: tokenCount(record["cachedReadTokens"]),
    cacheCreationTokens: tokenCount(record["cacheCreationTokens"]),
    reasoningTokens: tokenCount(record["reasoningTokens"]),
    modelCalls: tokenCount(record["modelCalls"]),
    costUsdTicks: typeof ticks === "number" && Number.isFinite(ticks) ? ticks : null,
  };
}

function toTokenTotals(totals: GrokTotals): TokenTotals {
  // Grok reports `inputTokens` inclusive of the cached portion, matching Codex.
  return {
    uncachedInputTokens: Math.max(
      0,
      totals.inputTokens - totals.cachedReadTokens - totals.cacheCreationTokens,
    ),
    cachedInputTokens: totals.cachedReadTokens,
    cacheCreationTokens: totals.cacheCreationTokens,
    outputTokens: totals.outputTokens,
    reasoningTokens: Math.min(totals.outputTokens, totals.reasoningTokens),
  };
}

function timestampOf(record: Record<string, unknown>, params: Record<string, unknown>) {
  const agentTimestampMs = asObject(params["_meta"])?.["agentTimestampMs"];
  if (typeof agentTimestampMs === "number" && Number.isFinite(agentTimestampMs)) {
    return agentTimestampMs;
  }
  const timestamp = record["timestamp"];
  if (typeof timestamp !== "number" || !Number.isFinite(timestamp)) return null;
  return timestamp > 1e12 ? timestamp : timestamp * 1000;
}

function modelEntries(usage: Record<string, unknown>) {
  const entries: Array<{ model: string; totals: GrokTotals }> = [];
  for (const [model, raw] of Object.entries(asObject(usage["modelUsage"]) ?? {})) {
    const totals = model.length === 0 ? null : readTotals(raw);
    if (totals !== null) entries.push({ model, totals });
  }
  return entries;
}

export function parseGrokLine(line: string): readonly UsageRecord[] {
  try {
    return parseGrokRecord(JSON.parse(line));
  } catch {
    return [];
  }
}

interface GrokTurn {
  readonly record: Record<string, unknown>;
  readonly params: Record<string, unknown>;
  readonly update: Record<string, unknown>;
  readonly usage: Record<string, unknown>;
}

function turnObjects(parsed: unknown): GrokTurn | null {
  const record = asObject(parsed);
  const params = asObject(record?.["params"]);
  const update = asObject(params?.["update"]);
  const usage = asObject(update?.["usage"]);
  return record === null || params === null || update === null || usage === null
    ? null
    : { record, params, update, usage };
}

interface CompletedTurn {
  readonly timestampMs: number;
  readonly sessionId: string;
  readonly promptId: string | null;
  readonly usage: Record<string, unknown>;
  readonly topLevel: GrokTotals;
}

function completedTurn(parsed: unknown): CompletedTurn | null {
  const line = turnObjects(parsed);
  if (line === null || line.update["sessionUpdate"] !== "turn_completed") return null;
  const timestampMs = timestampOf(line.record, line.params);
  const topLevel = readTotals(line.usage);
  if (timestampMs === null || topLevel === null) return null;
  return {
    timestampMs,
    sessionId: typeof line.params["sessionId"] === "string" ? line.params["sessionId"] : "",
    promptId: typeof line.update["prompt_id"] === "string" ? line.update["prompt_id"] : null,
    usage: line.usage,
    topLevel,
  };
}

interface GrokModelEntry {
  readonly model: string;
  readonly totals: GrokTotals;
}

/** A copy of a turn keeps its key; a resumed session's reused prompt id is told apart by time. */
function keyFor(turn: CompletedTurn, model: string): string | null {
  return turn.promptId === null
    ? null
    : `${turn.sessionId}:${turn.promptId}:${turn.timestampMs}:${model}`;
}

function turnRecord(
  turn: CompletedTurn,
  model: string,
  totals: TokenTotals,
  reportedCostUsd: number | null,
  calls: number,
): UsageRecord {
  return {
    provider: "grok",
    timestampMs: turn.timestampMs,
    sessionId: turn.sessionId,
    speed: "standard",
    model,
    totals,
    reportedCostUsd,
    ...(calls > 1 ? { modelCalls: calls } : {}),
    dedupeKey: keyFor(turn, model),
  };
}

function fallbackRecords(turn: CompletedTurn): UsageRecord[] {
  const totals = toTokenTotals(turn.topLevel);
  if (totalTokens(totals) === 0) return [];
  return [
    turnRecord(
      turn,
      "grok",
      totals,
      ticksToUsd(turn.topLevel.costUsdTicks),
      turn.topLevel.modelCalls,
    ),
  ];
}

/** Cost the turn reports beyond what its models price themselves, shared by token count. */
function sharedCost(entries: readonly GrokModelEntry[], turn: CompletedTurn) {
  let pricedCostUsd = 0;
  let unpricedTokens = 0;
  for (const { totals } of entries) {
    const tokens = totalTokens(toTokenTotals(totals));
    if (tokens === 0) continue;
    if (totals.costUsdTicks === null) unpricedTokens += tokens;
    else pricedCostUsd += ticksToUsd(totals.costUsdTicks) ?? 0;
  }
  const topLevelCostUsd = ticksToUsd(turn.topLevel.costUsdTicks);
  return {
    unpricedTokens,
    remainingCostUsd:
      topLevelCostUsd === null ? null : Math.max(0, topLevelCostUsd - pricedCostUsd),
  };
}

function modelCost(
  entry: GrokModelEntry,
  tokens: number,
  shared: ReturnType<typeof sharedCost>,
): number | null {
  const own = ticksToUsd(entry.totals.costUsdTicks);
  if (own !== null || shared.remainingCostUsd === null || shared.unpricedTokens === 0) return own;
  return shared.remainingCostUsd * (tokens / shared.unpricedTokens);
}

/** A model without its own count shares the turn's only when no other model is in it. */
function callCount(entry: GrokModelEntry, entryCount: number, turn: CompletedTurn): number {
  if (entry.totals.modelCalls > 0) return entry.totals.modelCalls;
  return entryCount === 1 ? turn.topLevel.modelCalls : 0;
}

function parseGrokRecord(parsed: unknown): readonly UsageRecord[] {
  const turn = completedTurn(parsed);
  if (turn === null) return [];
  const entries = modelEntries(turn.usage);
  if (entries.length === 0) return fallbackRecords(turn);
  const shared = sharedCost(entries, turn);
  const records: UsageRecord[] = [];
  for (const entry of entries) {
    const totals = toTokenTotals(entry.totals);
    const tokens = totalTokens(totals);
    if (tokens === 0) continue;
    records.push(
      turnRecord(
        turn,
        entry.model,
        totals,
        modelCost(entry, tokens, shared),
        callCount(entry, entries.length, turn),
      ),
    );
  }
  return records;
}

export const grokUsageFormat: TranscriptFormat<void> = {
  provider: "grok",
  usageMarkers: ['"turn_completed"'],
  // Only updates.jsonl carries usage; chat_history and events logs are large and have none.
  fileName: "updates.jsonl",
  parseLine: (line) => parseGrokLine(line),
};

export function grokDirectories(environment: NodeJS.ProcessEnv, home: string): string[] {
  const configured = environment["GROK_HOME"]?.trim();
  return [NodePath.resolve(configured || NodePath.join(home, ".grok"), "sessions")];
}
