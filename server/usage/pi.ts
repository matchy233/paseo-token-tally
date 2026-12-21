// Ported from T3 Code (MIT, Copyright (c) 2026 T3 Tools Inc.)
// Source: packages/provider-pi/src/server/usage.ts
import * as NodePath from "node:path";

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
  optional,
  originFields,
  parseTimestampMs,
  tokenCount,
  totalTokens,
  type TranscriptFormat,
  type UsageRecord,
} from "./records.js";

interface PiState {
  sessionId: string;
  /** Absent in states saved before the header's cwd was kept. */
  cwd?: string;
  pendingTools?: Record<string, PendingToolRef>;
}

const isPiState = (value: unknown): value is PiState => {
  const state = asObject(value);
  return (
    typeof state?.["sessionId"] === "string" &&
    optional(state["cwd"], (v) => typeof v === "string") &&
    optional(state["pendingTools"], isPendingToolMap)
  );
};

const text = (value: unknown): string | null =>
  typeof value === "string" && value.length > 0 ? value : null;

/** The object that carries `usage` and, for model turns, the provider and model. */
function usageSource(
  entry: Record<string, unknown>,
): { source: Record<string, unknown>; auxiliary: boolean } | null {
  const type = entry["type"];
  if (type === "compaction" || type === "branch_summary") return { source: entry, auxiliary: true };
  if (type === "usage") return { source: entry, auxiliary: false };
  if (type !== "message") return null;
  const message = asObject(entry["message"]);
  if (message?.["role"] === "toolResult") return { source: message, auxiliary: true };
  return message?.["role"] === "assistant" ? { source: message, auxiliary: false } : null;
}

type PiProvider = "pi" | "omp";

function parsePiRecord(
  parsed: unknown,
  state: PiState,
  provider: PiProvider,
): readonly UsageRecord[] {
  const entry = asObject(parsed);
  if (entry === null) return [];
  if (entry["type"] === "session") {
    const id = text(entry["id"]);
    if (id !== null) state.sessionId = id;
    const cwd = text(entry["cwd"]);
    if (cwd === null) delete state.cwd;
    else state.cwd = cwd;
    return [];
  }
  const id = text(entry["id"]);
  const timestamp = text(entry["timestamp"]);
  const found = usageSource(entry);
  const timestampMs = parseTimestampMs(timestamp);
  const usage = asObject(found?.source["usage"]);
  if (id === null || timestamp === null || found === null || usage === null) return [];
  if (timestampMs === null) return [];

  // Auxiliary tool/summary records lack model attribution; match Pi's breakdown.
  const reportedProvider = found.auxiliary ? null : text(found.source["provider"]);
  const rateModel = found.auxiliary
    ? null
    : (text(found.source["responseModel"]) ?? text(found.source["model"]));
  if (!found.auxiliary && (reportedProvider === null || rateModel === null)) return [];
  const model = found.auxiliary ? "Tools/summaries" : `${reportedProvider}/${rateModel}`;

  const outputTokens = tokenCount(usage["output"]);
  const totals = {
    // Pi's input/cache counters are already disjoint.
    uncachedInputTokens: tokenCount(usage["input"]),
    cachedInputTokens: tokenCount(usage["cacheRead"]),
    cacheCreationTokens: tokenCount(usage["cacheWrite"]),
    outputTokens,
    reasoningTokens: Math.min(
      outputTokens,
      tokenCount(usage["reasoning"] ?? usage["reasoningTokens"]),
    ),
  };
  const cost = asObject(usage["cost"])?.["total"];
  // Omitted Pi rates default to zero; use shared estimates without positive transcript cost.
  const reportedCostUsd =
    typeof cost === "number" && Number.isFinite(cost) && cost > 0 ? cost : null;
  if (totalTokens(totals) === 0 && reportedCostUsd === null) return [];
  return [
    {
      provider,
      timestampMs,
      model,
      ...(rateModel === null ? {} : { rateModel }),
      sessionId: state.sessionId,
      ...originFields(state.cwd),
      totals,
      reportedCostUsd,
      speed: "standard",
      // Forks preserve IDs/timestamps; short random IDs need timestamp/model to avoid cross-session collisions.
      dedupeKey: JSON.stringify([provider, id, timestamp, model]),
    },
  ];
}

function parsePiActivity(
  parsed: unknown,
  state: PiState,
  provider: PiProvider,
): readonly ActivityRecord[] {
  const entry = asObject(parsed);
  if (entry === null || entry["type"] !== "message") return [];
  const message = asObject(entry["message"]);
  const timestampMs = parseTimestampMs(text(entry["timestamp"]));
  if (message === null || timestampMs === null) return [];
  const origin = originFields(state.cwd);

  if (message["role"] === "assistant" && Array.isArray(message["content"])) {
    const activities: ActivityRecord[] = [];
    for (const rawBlock of message["content"]) {
      const block = asObject(rawBlock);
      if (block === null || (block["type"] !== "toolCall" && block["type"] !== "tool_use")) {
        continue;
      }
      const rawName = text(block["name"]);
      if (rawName === null) continue;
      const callId = text(block["id"]);
      const args = asObject(block["arguments"] ?? block["input"]);
      const items = classifyToolCall(rawName, args);
      if (items.length === 0) continue;
      const estInputTokens = estimatePayloadTokens(block["arguments"] ?? block["input"]);
      if (callId !== null) {
        const pending = (state.pendingTools ??= {});
        rememberPendingTool(pending, callId, items[0]!);
      }
      for (const [index, item] of items.entries()) {
        activities.push({
          provider,
          timestampMs,
          sessionId: state.sessionId,
          ...origin,
          kind: item.kind,
          ...(item.namespace === undefined ? {} : { namespace: item.namespace }),
          name: item.name,
          calls: 1,
          errors: 0,
          ...(index === 0 && estInputTokens > 0 ? { estInputTokens } : {}),
          dedupeKey:
            callId === null
              ? null
              : index === 0
                ? `${provider}:tool:${callId}`
                : `${provider}:tool:${callId}:${index}`,
        });
      }
    }
    return activities;
  }

  if (message["role"] === "toolResult") {
    const callId = text(message["toolCallId"]) ?? text(message["tool_use_id"]);
    const pendingRef = callId !== null ? state.pendingTools?.[callId] : undefined;
    if (callId !== null && state.pendingTools && callId in state.pendingTools) {
      delete state.pendingTools[callId];
    }
    const isError = message["isError"] === true || message["is_error"] === true;
    const estOutputTokens = estimatePayloadTokens(message["content"] ?? message["output"]);
    if (!isError && estOutputTokens === 0) return [];
    const ref = pendingRef ?? classifyToolCall(text(message["toolName"]) ?? "")[0];
    if (ref === undefined) return [];
    return [
      {
        provider,
        timestampMs,
        sessionId: state.sessionId,
        ...origin,
        kind: ref.kind,
        ...(ref.namespace === undefined ? {} : { namespace: ref.namespace }),
        name: ref.name,
        calls: 0,
        errors: isError ? 1 : 0,
        ...(estOutputTokens > 0 ? { estOutputTokens } : {}),
        dedupeKey: callId === null ? null : `${provider}:tool:${callId}`,
      },
    ];
  }

  return [];
}

function createPiUsageFormat(provider: PiProvider): TranscriptFormat<PiState> {
  return {
    provider,
    usageMarkers: ['"usage"', '"session"'],
    activityMarkers: ['"toolCall"', '"tool_use"', '"toolResult"'],
    parseLine: (line, state) => {
      try {
        return parsePiRecord(JSON.parse(line), state, provider);
      } catch {
        return [];
      }
    },
    parseActivityLine: (line, state) => {
      try {
        return parsePiActivity(JSON.parse(line), state, provider);
      } catch {
        return [];
      }
    },
    state: { initial: () => ({ sessionId: "" }), isValid: isPiState },
  };
}

export const piUsageFormat: TranscriptFormat<PiState> = createPiUsageFormat("pi");
export const ompUsageFormat: TranscriptFormat<PiState> = createPiUsageFormat("omp");

/** Parses one file's lines the way a scan does, with one state for the file. */
export function parsePiLines(lines: readonly string[]): readonly UsageRecord[] {
  const state: PiState = { sessionId: "" };
  return lines.flatMap((line) => piUsageFormat.parseLine(line, state));
}

export function parseOmpLines(lines: readonly string[]): readonly UsageRecord[] {
  const state: PiState = { sessionId: "" };
  return lines.flatMap((line) => ompUsageFormat.parseLine(line, state));
}

/** Where Pi stores session JSONL files, matching Pi's own lookup. */
export function piDirectories(environment: NodeJS.ProcessEnv, home: string): string[] {
  const expand = (value: string) =>
    value === "~" || value.startsWith("~/") || value.startsWith("~\\")
      ? NodePath.join(home, value.slice(1))
      : value;
  const sessionDir = environment["PI_CODING_AGENT_SESSION_DIR"]?.trim();
  if (sessionDir) return [NodePath.resolve(expand(sessionDir))];
  const agentDir = environment["PI_CODING_AGENT_DIR"]?.trim();
  return [
    NodePath.resolve(agentDir ? expand(agentDir) : NodePath.join(home, ".pi", "agent"), "sessions"),
  ];
}

/** OMP (oh-my-pi) uses Pi's session JSONL format under its own agent directory. */
export function ompDirectories(environment: NodeJS.ProcessEnv, home: string): string[] {
  const expand = (value: string) =>
    value === "~" || value.startsWith("~/") || value.startsWith("~\\")
      ? NodePath.join(home, value.slice(1))
      : value;
  const sessionDir = environment["OMP_CODING_AGENT_SESSION_DIR"]?.trim();
  if (sessionDir) return [NodePath.resolve(expand(sessionDir))];
  const agentDir = environment["OMP_CODING_AGENT_DIR"]?.trim();
  return [
    NodePath.resolve(agentDir ? expand(agentDir) : NodePath.join(home, ".omp", "agent"), "sessions"),
  ];
}
