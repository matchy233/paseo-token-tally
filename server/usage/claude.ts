// Ported from T3 Code (MIT, Copyright (c) 2026 T3 Tools Inc.)
// Source: apps/server/src/provider/Drivers/claudeUsage.ts
import * as NodePath from "node:path";

import {
  asObject,
  nonEmptyString,
  originFields,
  parseTimestampMs,
  tokenCount,
  type TranscriptFormat,
  type UsageRecord,
} from "./records.js";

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

export const claudeUsageFormat: TranscriptFormat<void> = {
  provider: "claude",
  usageMarkers: ['"usage"'],
  parseLine: (line) => parseClaudeLine(line),
};

/**
 * T3 reads each configured Claude home plus the default one. Paseo has no such setting, so read
 * `$CLAUDE_CONFIG_DIR`, `~/.claude` and every `~/.claude.<name>` profile directory.
 * `homeDirectoryNames` are the names of directories directly inside `home`.
 */
export function claudeDirectories(
  environment: NodeJS.ProcessEnv,
  home: string,
  homeDirectoryNames: readonly string[],
): string[] {
  const configured = environment["CLAUDE_CONFIG_DIR"]?.trim();
  const homes = [
    ...(configured ? [NodePath.normalize(configured)] : []),
    NodePath.join(home, ".claude"),
    ...homeDirectoryNames
      .filter((name) => name.startsWith(".claude.") && name.length > ".claude.".length)
      .map((name) => NodePath.join(home, name)),
  ];
  return [...new Set(homes)].map((dir) => NodePath.join(dir, "projects"));
}
