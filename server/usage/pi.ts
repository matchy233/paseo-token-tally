// Ported from T3 Code (MIT, Copyright (c) 2026 T3 Tools Inc.)
// Source: packages/provider-pi/src/server/usage.ts
import * as NodePath from "node:path";

import {
  blocksOf,
  classifyToolCall,
  isPendingTools,
  toolCallRecords,
  toolResultRecords,
  type ActivityRecord,
  type PendingTools,
} from "./activity.js";
import { absentOr, asObject, isString, nonEmptyString, shapeOf } from "../json.js";
import {
  parseTimestampMs,
  tokenCount,
  totalTokens,
  type LineRecords,
  type TranscriptFormat,
  type UsageRecord,
} from "./records.js";

interface PiState {
  sessionId: string;
  /** Absent in states saved before the header's cwd was kept. */
  cwd?: string;
  pendingTools?: PendingTools;
}

type PiProvider = "pi" | "omp";
type Fields = Record<string, unknown>;

/** The object that carries `usage`; tool and summary records name no model of their own. */
function usageSource(entry: Fields, message: Fields | null) {
  switch (entry["type"]) {
    case "compaction":
    case "branch_summary":
      return { source: entry, auxiliary: true };
    case "usage":
    case "model_usage":
      return { source: entry, auxiliary: false };
    case "message":
      if (message?.["role"] === "toolResult") return { source: message, auxiliary: true };
      if (message?.["role"] === "assistant") return { source: message, auxiliary: false };
  }
  return null;
}

const parse =
  (provider: PiProvider) =>
  (entry: Fields, state: PiState): LineRecords => {
    const id = nonEmptyString(entry["id"]);
    if (entry["type"] === "session") {
      state.sessionId = id ?? state.sessionId;
      state.cwd = nonEmptyString(entry["cwd"]);
      return {};
    }
    const { timestamp } = entry;
    const timestampMs = parseTimestampMs(timestamp);
    if (timestampMs === null) return {};
    const origin = { provider, timestampMs, sessionId: state.sessionId, cwd: state.cwd };
    const message = asObject(entry["message"]);

    function usageRecords(): UsageRecord[] {
      const found = usageSource(entry, message);
      const usage = asObject(found?.source["usage"]);
      if (id === undefined || found === null || usage === null) return [];
      const { source, auxiliary } = found;
      const reportedProvider = nonEmptyString(source["provider"]);
      const reported = nonEmptyString(source["responseModel"]) ?? nonEmptyString(source["model"]);
      const rateModel = auxiliary ? undefined : reported;
      if (!auxiliary && (reportedProvider === undefined || rateModel === undefined)) return [];
      // Auxiliary records match Pi's breakdown.
      const model = auxiliary ? "Tools/summaries" : `${reportedProvider}/${rateModel}`;
      const outputTokens = tokenCount(usage["output"]);
      const reasoning = tokenCount(usage["reasoning"] ?? usage["reasoningTokens"]);
      const totals = {
        // Pi's input/cache counters are already disjoint.
        uncachedInputTokens: tokenCount(usage["input"]),
        cachedInputTokens: tokenCount(usage["cacheRead"]),
        cacheCreationTokens: tokenCount(usage["cacheWrite"]),
        outputTokens,
        reasoningTokens: Math.min(outputTokens, reasoning),
      };
      const cost = asObject(usage["cost"])?.["total"];
      // Omitted Pi rates default to zero; use shared estimates without positive transcript cost.
      const reportedCostUsd = Number.isFinite(cost) && Number(cost) > 0 ? Number(cost) : null;
      if (totalTokens(totals) === 0 && reportedCostUsd === null) return [];
      // Forks preserve IDs/timestamps; short random IDs need timestamp/model to avoid cross-session collisions.
      const dedupeKey = JSON.stringify([provider, id, timestamp, model]);
      return [
        { ...origin, model, rateModel, totals, reportedCostUsd, speed: "standard", dedupeKey },
      ];
    }

    function activityRecords(): ActivityRecord[] {
      if (entry["type"] !== "message" || message === null) return [];
      const { role, content } = message;
      if (role === "toolResult") {
        const callId =
          nonEmptyString(message["toolCallId"]) ?? nonEmptyString(message["tool_use_id"]);
        const isError = message["isError"] === true || message["is_error"] === true;
        const output = content ?? message["output"];
        const name = nonEmptyString(message["toolName"]);
        return toolResultRecords(origin, state, callId ?? null, isError, output, name);
      }
      if (role !== "assistant") return [];
      return blocksOf(content, "toolCall", "tool_use").flatMap((block) => {
        const input = block["arguments"] ?? block["input"];
        const items = classifyToolCall(nonEmptyString(block["name"]) ?? "", asObject(input));
        return toolCallRecords(origin, state, nonEmptyString(block["id"]) ?? null, items, input);
      });
    }

    return { records: usageRecords(), activities: activityRecords() };
  };

const piFormat = (provider: PiProvider): TranscriptFormat<PiState> => ({
  provider,
  marker: /"(usage|session|toolCall|tool_use|toolResult)"/,
  initial: () => ({ sessionId: "" }),
  isState: shapeOf<PiState>({
    sessionId: isString,
    cwd: absentOr(isString),
    pendingTools: absentOr(isPendingTools),
  }),
  parse: parse(provider),
});

export const piUsageFormat = piFormat("pi");
export const ompUsageFormat = piFormat("omp");

const sessionDirectories =
  (provider: PiProvider) =>
  (environment: NodeJS.ProcessEnv, home: string): string[] => {
    const prefix = `${provider.toUpperCase()}_CODING_AGENT`;
    const expand = (value: string) =>
      /^~(?=$|[/\\])/.test(value) ? NodePath.join(home, value.slice(1)) : value;
    const sessionDir = environment[`${prefix}_SESSION_DIR`]?.trim();
    if (sessionDir) return [NodePath.resolve(expand(sessionDir))];
    const agentDir = environment[`${prefix}_DIR`]?.trim();
    const root = agentDir ? expand(agentDir) : NodePath.join(home, `.${provider}`, "agent");
    return [NodePath.resolve(root, "sessions")];
  };

export const piDirectories = sessionDirectories("pi");
export const ompDirectories = sessionDirectories("omp");
