// GitHub Copilot CLI writes one `events.jsonl` per session under `~/.copilot/session-state`.
// It records one `session.usage_record` per billed API call with token counts and cache writes.
import * as NodePath from "node:path";

import {
  asObject,
  optional,
  originFields,
  parseTimestampMs,
  tokenCount,
  totalTokens,
  type TranscriptFormat,
  type UsageRecord,
} from "./records.js";

interface CopilotState {
  sessionId: string;
  cwd?: string;
}

const isCopilotState = (value: unknown): value is CopilotState => {
  const state = asObject(value);
  return (
    state !== null &&
    typeof state["sessionId"] === "string" &&
    optional(state["cwd"], (v) => typeof v === "string")
  );
};

const text = (value: unknown): string | null =>
  typeof value === "string" && value.length > 0 ? value : null;

function parseCopilotRecord(parsed: unknown, state: CopilotState): readonly UsageRecord[] {
  const entry = asObject(parsed);
  const data = asObject(entry?.["data"]);
  if (entry === null || data === null) return [];

  if (entry["type"] === "session.start") {
    const id = text(data["sessionId"]);
    if (id !== null) state.sessionId = id;
    const cwd = text(asObject(data["context"])?.["cwd"]);
    if (cwd !== null) state.cwd = cwd;
    return [];
  }
  if (entry["type"] !== "session.usage_record") return [];

  const usage = asObject(data["usage"]);
  const timestampMs = parseTimestampMs(entry["timestamp"]);
  if (usage === null || timestampMs === null) return [];
  const model = text(usage["model"]);
  if (model === null) return [];

  // `inputTokens` is the total prompt, including cache reads and cache writes (its tokenDetails
  // break down as `input + cache_read + cache_write`). Output includes reasoning.
  const cacheRead = tokenCount(usage["cacheReadTokens"]);
  const cacheWrite = tokenCount(usage["cacheWriteTokens"]);
  const outputTokens = tokenCount(usage["outputTokens"]);
  const totals = {
    uncachedInputTokens: Math.max(0, tokenCount(usage["inputTokens"]) - cacheRead - cacheWrite),
    cachedInputTokens: cacheRead,
    cacheCreationTokens: cacheWrite,
    outputTokens,
    reasoningTokens: Math.min(outputTokens, tokenCount(usage["reasoningTokens"])),
  };
  if (totalTokens(totals) === 0) return [];

  const accounting = asObject(usage["accounting"]);
  const sessionId = state.sessionId || text(accounting?.["sourceSessionId"]) || "";
  const id = text(entry["id"]) ?? text(accounting?.["usageId"]) ?? text(usage["serviceRequestId"]);
  return [
    {
      provider: "copilot",
      timestampMs,
      model,
      sessionId,
      ...originFields(state.cwd),
      totals,
      // The CLI's `cost` is an internal credit factor, not USD; price from the rate table.
      reportedCostUsd: null,
      speed: "standard",
      dedupeKey: id === null ? null : `copilot:${id}`,
    },
  ];
}

export const copilotUsageFormat: TranscriptFormat<CopilotState> = {
  provider: "copilot",
  usageMarkers: ['"session.start"', '"session.usage_record"'],
  fileName: "events.jsonl",
  parseLine: (line, state) => {
    try {
      return parseCopilotRecord(JSON.parse(line), state);
    } catch {
      return [];
    }
  },
  state: { initial: () => ({ sessionId: "" }), isValid: isCopilotState },
};

/** Parses one Copilot events file's lines the way a scan does, with one state for the file. */
export function parseCopilotLines(lines: readonly string[]): readonly UsageRecord[] {
  const state: CopilotState = { sessionId: "" };
  return lines.flatMap((line) => copilotUsageFormat.parseLine(line, state));
}

/** Where GitHub Copilot CLI stores its per-session event folders. */
export function copilotDirectory(environment: NodeJS.ProcessEnv, home: string): string {
  const configured = environment["COPILOT_HOME"]?.trim();
  return NodePath.resolve(
    configured ? configured : NodePath.join(home, ".copilot"),
    "session-state",
  );
}
