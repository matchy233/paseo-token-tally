// Ported from T3 Code (MIT, Copyright (c) 2026 T3 Tools Inc.)
// Source: apps/server/src/provider/Drivers/claudeUsage.ts
import {
  classifyToolCall,
  estimatePayloadTokens,
  isPendingToolMap,
  rememberPendingTool,
  type ActivityRecord,
  type PendingToolRef,
} from "./activity.js";
import {
  asObject,
  nonEmptyString,
  originFields,
  parseTimestampMs,
  tokenCount,
  type TranscriptFormat,
  type UsageRecord,
} from "./records.js";

export interface ClaudeScanState {
  pendingTools: Record<string, PendingToolRef>;
}

export function initialClaudeScanState(): ClaudeScanState {
  return { pendingTools: {} };
}

function isClaudeScanState(value: unknown): value is ClaudeScanState {
  const state = asObject(value);
  return state !== null && isPendingToolMap(state["pendingTools"]);
}

// Claude Code uses this model for local placeholders that never reached the API.
export const CLAUDE_SYNTHETIC_MODEL = "<synthetic>";

/**
 * Claude Code repeats a message's `dedupeKey` for each assistant content block.
 * Subagent blocks can progress from stream-start to final usage, so callers
 * must count each key once using the maximum of each token channel.
 */
export function parseClaudeLine(line: string): readonly UsageRecord[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch {
    return [];
  }
  return parseClaudeRecord(parsed);
}

function cacheCreation1h(usage: Record<string, unknown>): { cacheCreation1hTokens?: number } {
  const split = asObject(usage["cache_creation"]);
  if (split === null) return {};
  const tokens = tokenCount(split["ephemeral_1h_input_tokens"]);
  return tokens > 0 ? { cacheCreation1hTokens: tokens } : {};
}

function usageTotals(usage: Record<string, unknown>): UsageRecord["totals"] {
  return {
    uncachedInputTokens: tokenCount(usage["input_tokens"]),
    cachedInputTokens: tokenCount(usage["cache_read_input_tokens"]),
    cacheCreationTokens: tokenCount(usage["cache_creation_input_tokens"]),
    outputTokens: tokenCount(usage["output_tokens"]),
    // Anthropic folds thinking tokens into output and does not break them out.
    reasoningTokens: 0,
  };
}

const usableModel = (value: unknown): string =>
  typeof value === "string" && value !== CLAUDE_SYNTHETIC_MODEL ? value : "";

const stringOrNull = (value: unknown): string | null => (typeof value === "string" ? value : null);

function parseClaudeRecord(parsed: unknown): readonly UsageRecord[] {
  const record = asObject(parsed);
  if (record === null || record["type"] !== "assistant") return [];
  const message = asObject(record["message"]);
  const usage = message === null ? null : asObject(message["usage"]);
  if (message === null || usage === null) return [];
  const timestampMs = parseTimestampMs(record["timestamp"]);
  const model = usableModel(message["model"]);
  if (timestampMs === null || model.length === 0) return [];

  const messageId = stringOrNull(message["id"]);
  const requestId = stringOrNull(record["requestId"]);
  const dedupeKey =
    messageId === null && requestId === null ? null : `${messageId ?? ""}:${requestId ?? ""}`;
  const cost = record["costUSD"];

  const executor: UsageRecord = {
    provider: "claude",
    timestampMs,
    model,
    sessionId: stringOrNull(record["sessionId"]) ?? "",
    ...originFields(nonEmptyString(record["cwd"])),
    totals: usageTotals(usage),
    ...cacheCreation1h(usage),
    reportedCostUsd: typeof cost === "number" && Number.isFinite(cost) ? cost : null,
    speed: usage["speed"] === "fast" ? "fast" : "standard",
    dedupeKey,
  };
  return [executor, ...advisorRecords(executor, usage["iterations"])];
}

// Top-level `usage` is the executor's alone. Advisor calls run on another model at its own rates
// and appear only in `iterations`, so each one is its own record under that model.
function advisorRecords(executor: UsageRecord, iterations: unknown): UsageRecord[] {
  if (!Array.isArray(iterations)) return [];
  const records: UsageRecord[] = [];
  for (const [index, iteration] of iterations.entries()) {
    const advisor = asObject(iteration);
    if (advisor === null || advisor["type"] !== "advisor_message") continue;
    const model = usableModel(advisor["model"]);
    if (model.length === 0) continue;
    records.push({
      provider: "claude",
      timestampMs: executor.timestampMs,
      model,
      sessionId: executor.sessionId,
      ...originFields(executor.cwd),
      totals: usageTotals(advisor),
      ...cacheCreation1h(advisor),
      reportedCostUsd: null,
      speed: executor.speed,
      dedupeKey: executor.dedupeKey === null ? null : `${executor.dedupeKey}:advisor:${index}`,
    });
  }
  return records;
}

export function parseClaudeActivityLine(
  line: string,
  state: ClaudeScanState = initialClaudeScanState(),
): readonly ActivityRecord[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch {
    return [];
  }
  const record = asObject(parsed);
  if (record === null) return [];
  const type = record["type"];
  if (type !== "assistant" && type !== "user") return [];
  const message = asObject(record["message"]);
  const content = message?.["content"];
  if (!Array.isArray(content)) return [];
  const timestampMs = parseTimestampMs(record["timestamp"]);
  if (timestampMs === null) return [];
  const sessionId = stringOrNull(record["sessionId"]) ?? "";
  const origin = originFields(nonEmptyString(record["cwd"]));
  const activities: ActivityRecord[] = [];

  if (type === "assistant") {
    for (const rawBlock of content) {
      const block = asObject(rawBlock);
      if (block === null || block["type"] !== "tool_use") continue;
      const rawName = stringOrNull(block["name"]);
      if (rawName === null) continue;
      const toolId = stringOrNull(block["id"]);
      const inputObj = asObject(block["input"]);
      const items = classifyToolCall(rawName, inputObj);
      if (items.length === 0) continue;
      const estInputTokens = estimatePayloadTokens(block["input"]);
      if (toolId !== null) {
        const pending = (state.pendingTools ??= {});
        rememberPendingTool(pending, toolId, items[0]!);
      }
      for (const [index, item] of items.entries()) {
        activities.push({
          provider: "claude",
          timestampMs,
          sessionId,
          ...origin,
          kind: item.kind,
          ...(item.namespace === undefined ? {} : { namespace: item.namespace }),
          name: item.name,
          calls: 1,
          errors: 0,
          ...(index === 0 && estInputTokens > 0 ? { estInputTokens } : {}),
          dedupeKey:
            toolId === null
              ? null
              : index === 0
                ? `claude:tool:${toolId}`
                : `claude:tool:${toolId}:${index}`,
        });
      }
    }
    return activities;
  }

  for (const rawBlock of content) {
    const block = asObject(rawBlock);
    if (block === null || block["type"] !== "tool_result") continue;
    const toolUseId = stringOrNull(block["tool_use_id"]);
    if (toolUseId === null) continue;
    const ref = state.pendingTools?.[toolUseId];
    if (state.pendingTools && toolUseId in state.pendingTools) {
      delete state.pendingTools[toolUseId];
    }
    if (ref === undefined) continue;
    const isError = block["is_error"] === true;
    const estOutputTokens = estimatePayloadTokens(block["content"]);
    if (!isError && estOutputTokens === 0) continue;
    activities.push({
      provider: "claude",
      timestampMs,
      sessionId,
      ...origin,
      kind: ref.kind,
      ...(ref.namespace === undefined ? {} : { namespace: ref.namespace }),
      name: ref.name,
      calls: 0,
      errors: isError ? 1 : 0,
      ...(estOutputTokens > 0 ? { estOutputTokens } : {}),
      dedupeKey: `claude:tool:${toolUseId}`,
    });
  }
  return activities;
}

export const claudeUsageFormat: TranscriptFormat<ClaudeScanState> = {
  provider: "claude",
  usageMarkers: ['"usage"'],
  activityMarkers: ['"tool_use"', '"tool_result"'],
  parseLine: (line) => parseClaudeLine(line),
  parseActivityLine: (line, state) => parseClaudeActivityLine(line, state),
  state: { initial: initialClaudeScanState, isValid: isClaudeScanState },
};
