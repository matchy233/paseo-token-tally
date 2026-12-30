// Ported from T3 Code (MIT, Copyright (c) 2026 T3 Tools Inc.)
// Source: packages/provider-grok/src/server/usage.ts
import * as NodePath from "node:path";

import { asObject, isString, nonEmptyString } from "../json.js";
import {
  inclusiveTotals,
  STATELESS,
  tokenCount,
  totalTokens,
  type LineRecords,
  type TranscriptFormat,
  type UsageRecord,
} from "./records.js";

const COST_USD_TICKS_PER_DOLLAR = 10_000_000_000;

const finite = (value: unknown): number | null => (Number.isFinite(value) ? Number(value) : null);

const ticksToUsd = (ticks: number | null) =>
  ticks === null || ticks < 0 ? null : ticks / COST_USD_TICKS_PER_DOLLAR;

function readCounts(usage: Record<string, unknown>) {
  // Grok reports `inputTokens` inclusive of the cached portion, matching Codex.
  const totals = inclusiveTotals(
    usage["inputTokens"],
    usage["cachedReadTokens"],
    usage["cacheCreationTokens"],
    usage["outputTokens"],
    usage["reasoningTokens"],
  );
  return {
    totals,
    tokens: totalTokens(totals),
    calls: tokenCount(usage["modelCalls"]),
    costTicks: finite(usage["costUsdTicks"]),
  };
}

function parse(entry: Record<string, unknown>): LineRecords {
  const params = asObject(entry["params"]);
  const update = asObject(params?.["update"]);
  const usage = asObject(update?.["usage"]);
  const seconds = finite(entry["timestamp"]);
  const timestampMs =
    finite(asObject(params?.["_meta"])?.["agentTimestampMs"]) ??
    (seconds === null || seconds > 1e12 ? seconds : seconds * 1000);
  if (update?.["sessionUpdate"] !== "turn_completed" || usage === null || timestampMs === null) {
    return {};
  }

  const turn = readCounts(usage);
  const models = Object.entries(asObject(usage["modelUsage"]) ?? {}).flatMap(([model, counts]) => {
    const counted = asObject(counts);
    return model === "" || counted === null ? [] : [{ model, ...readCounts(counted) }];
  });
  const entries = models.length > 0 ? models : [{ model: "grok", ...turn }];

  let pricedUsd = 0;
  let unpricedTokens = 0;
  for (const { tokens, costTicks } of entries) {
    if (costTicks === null) unpricedTokens += tokens;
    else if (tokens > 0) pricedUsd += ticksToUsd(costTicks) ?? 0;
  }
  const turnUsd = ticksToUsd(turn.costTicks);
  /** Cost the turn reports beyond what its models price themselves, shared by token count. */
  const sharedUsd = (tokens: number) =>
    turnUsd === null || unpricedTokens === 0
      ? null
      : Math.max(0, turnUsd - pricedUsd) * (tokens / unpricedTokens);

  const sessionId = nonEmptyString(params?.["sessionId"]) ?? "";
  const promptId = update["prompt_id"];
  const records = entries
    .filter(({ tokens }) => tokens > 0)
    .map(({ model, totals, tokens, calls, costTicks }): UsageRecord => {
      // A model without its own count has the turn's only when no other model is in it.
      const modelCalls = calls > 0 || entries.length > 1 ? calls : turn.calls;
      return {
        provider: "grok",
        timestampMs,
        sessionId,
        speed: "standard",
        model,
        totals,
        reportedCostUsd: ticksToUsd(costTicks) ?? sharedUsd(tokens),
        modelCalls: modelCalls > 1 ? modelCalls : undefined,
        // A copy of a turn keeps its key; a resumed session's reused prompt id is told apart by time.
        dedupeKey: isString(promptId) ? `${sessionId}:${promptId}:${timestampMs}:${model}` : null,
      };
    });
  return { records };
}

export const grokUsageFormat: TranscriptFormat<null> = {
  ...STATELESS,
  provider: "grok",
  marker: /"turn_completed"/,
  // Only updates.jsonl carries usage; chat_history and events logs are large and have none.
  fileName: "updates.jsonl",
  parse,
};

export function grokDirectories(environment: NodeJS.ProcessEnv, home: string): string[] {
  const configured = environment["GROK_HOME"]?.trim();
  return [NodePath.resolve(configured || NodePath.join(home, ".grok"), "sessions")];
}
