// Ported from T3 Code (MIT, Copyright (c) 2026 T3 Tools Inc.)
// Source: apps/server/src/provider/Drivers/claudeUsage.ts
import {
  blocksOf,
  classifyToolCall,
  isPendingTools,
  toolCallRecords,
  toolResultRecords,
  type PendingTools,
} from "./activity.js";
import { asObject, isString, nonEmptyString, shapeOf } from "../json.js";
import {
  parseTimestampMs,
  tokenCount,
  type LineRecords,
  type TranscriptFormat,
  type UsageRecord,
} from "./records.js";

interface ClaudeState {
  pendingTools: PendingTools;
}

// Claude Code uses this model for local placeholders that never reached the API.
const SYNTHETIC_MODEL = "<synthetic>";

function parse(entry: Record<string, unknown>, state: ClaudeState): LineRecords {
  const message = asObject(entry["message"]);
  const timestampMs = parseTimestampMs(entry["timestamp"]);
  if (message === null || timestampMs === null) return {};
  const origin = {
    provider: "claude",
    timestampMs,
    sessionId: nonEmptyString(entry["sessionId"]) ?? "",
    cwd: nonEmptyString(entry["cwd"]),
  } as const;

  if (entry["type"] === "user") {
    const activities = blocksOf(message["content"], "tool_result").flatMap((block) => {
      const { tool_use_id: id, is_error: isError, content } = block;
      return isString(id) ? toolResultRecords(origin, state, id, isError === true, content) : [];
    });
    return { activities };
  }
  if (entry["type"] !== "assistant") return {};

  const activities = blocksOf(message["content"], "tool_use").flatMap(({ id, name, input }) => {
    const items = classifyToolCall(nonEmptyString(name) ?? "", asObject(input));
    return toolCallRecords(origin, state, isString(id) ? id : null, items, input);
  });
  const usage = asObject(message["usage"]);
  if (usage === null) return { activities };

  const speed = usage["speed"] === "fast" ? "fast" : "standard";
  const request = (
    counted: Record<string, unknown>,
    model: unknown,
    cost: unknown,
    dedupeKey: string | null,
  ): UsageRecord[] => {
    if (!isString(model) || model === "" || model === SYNTHETIC_MODEL) return [];
    const written = asObject(counted["cache_creation"]);
    const record: UsageRecord = {
      ...origin,
      model,
      totals: {
        uncachedInputTokens: tokenCount(counted["input_tokens"]),
        cachedInputTokens: tokenCount(counted["cache_read_input_tokens"]),
        cacheCreationTokens: tokenCount(counted["cache_creation_input_tokens"]),
        outputTokens: tokenCount(counted["output_tokens"]),
        // Anthropic folds thinking tokens into output and does not break them out.
        reasoningTokens: 0,
      },
      cacheCreation1hTokens: tokenCount(written?.["ephemeral_1h_input_tokens"]) || undefined,
      reportedCostUsd: Number.isFinite(cost) ? Number(cost) : null,
      speed,
      dedupeKey,
    };
    return [record];
  };

  // Claude Code repeats a message's key for each assistant content block. Subagent blocks can
  // progress from stream-start to final usage, so callers must count each key once using the
  // maximum of each token channel.
  const ids = [message["id"], entry["requestId"]];
  const key = ids.some(isString) ? ids.map((id) => (isString(id) ? id : "")).join(":") : null;
  const executor = request(usage, message["model"], entry["costUSD"], key);
  // Top-level `usage` is the executor's alone. Advisor calls run on another model at its own rates
  // and appear only in `iterations`, so each one is its own record under that model.
  const { iterations } = usage;
  const advisors = (Array.isArray(iterations) ? iterations : []).flatMap((iteration, index) => {
    const advisor = asObject(iteration);
    return executor.length > 0 && advisor?.["type"] === "advisor_message"
      ? request(advisor, advisor["model"], null, key && `${key}:advisor:${index}`)
      : [];
  });
  return { records: [...executor, ...advisors], activities };
}

export const claudeUsageFormat: TranscriptFormat<ClaudeState> = {
  provider: "claude",
  marker: /"usage"|"tool_use"|"tool_result"/,
  initial: () => ({ pendingTools: {} }),
  isState: shapeOf<ClaudeState>({ pendingTools: isPendingTools }),
  parse,
};
