// Ported from T3 Code (MIT, Copyright (c) 2026 T3 Tools Inc.)
// Source: packages/provider-grok/src/server/usage.ts
import * as NodePath from "node:path";

import type { TokenTotals } from "../../shared/usage.js";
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

function parseGrokRecord(parsed: unknown): readonly UsageRecord[] {
  const record = asObject(parsed);
  const params = asObject(record?.["params"]);
  const update = asObject(params?.["update"]);
  const usage = asObject(update?.["usage"]);
  if (record === null || params === null || update === null || usage === null) return [];
  if (update["sessionUpdate"] !== "turn_completed") return [];

  const timestampMs = timestampOf(record, params);
  const topLevel = readTotals(usage);
  if (timestampMs === null || topLevel === null) return [];

  const sessionId = typeof params["sessionId"] === "string" ? params["sessionId"] : "";
  // Prompt ids restart with each Grok process, so a resumed session reuses them.
  const promptId = typeof update["prompt_id"] === "string" ? update["prompt_id"] : null;
  const keyFor = (model: string) =>
    promptId === null ? null : `${sessionId}:${promptId}:${timestampMs}:${model}`;
  const base = { provider: "grok", timestampMs, sessionId, speed: "standard" } as const;

  const entries = modelEntries(usage);
  if (entries.length === 0) {
    const totals = toTokenTotals(topLevel);
    if (totalTokens(totals) === 0) return [];
    return [
      {
        ...base,
        model: "grok",
        totals,
        reportedCostUsd: ticksToUsd(topLevel.costUsdTicks),
        ...(topLevel.modelCalls > 1 ? { modelCalls: topLevel.modelCalls } : {}),
        // No prompt id means two same-second updates cannot be told apart.
        dedupeKey: keyFor("grok"),
      },
    ];
  }

  // Cost the turn reports beyond what its models price themselves is shared by token count.
  const topLevelCostUsd = ticksToUsd(topLevel.costUsdTicks);
  let pricedCostUsd = 0;
  let unpricedTokens = 0;
  for (const { totals } of entries) {
    const tokens = totalTokens(toTokenTotals(totals));
    if (tokens === 0) continue;
    if (totals.costUsdTicks === null) unpricedTokens += tokens;
    else pricedCostUsd += ticksToUsd(totals.costUsdTicks) ?? 0;
  }
  const remainingCostUsd =
    topLevelCostUsd === null ? null : Math.max(0, topLevelCostUsd - pricedCostUsd);

  return entries.flatMap(({ model, totals: modelTotals }): UsageRecord[] => {
    const totals = toTokenTotals(modelTotals);
    const tokens = totalTokens(totals);
    if (tokens === 0) return [];
    let reportedCostUsd = ticksToUsd(modelTotals.costUsdTicks);
    if (reportedCostUsd === null && remainingCostUsd !== null && unpricedTokens > 0) {
      reportedCostUsd = remainingCostUsd * (tokens / unpricedTokens);
    }
    const calls =
      modelTotals.modelCalls > 0
        ? modelTotals.modelCalls
        : entries.length === 1
          ? topLevel.modelCalls
          : 0;
    return [
      {
        ...base,
        model,
        totals,
        reportedCostUsd,
        ...(calls > 1 ? { modelCalls: calls } : {}),
        dedupeKey: keyFor(model),
      },
    ];
  });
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
