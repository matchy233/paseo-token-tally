// Ported from T3 Code (MIT, Copyright (c) 2026 T3 Tools Inc.)
// Source: packages/provider-pi/src/server/usage.ts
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

interface PiState {
  sessionId: string;
  /** Absent in states saved before the header's cwd was kept. */
  cwd?: string;
}

const isPiState = (value: unknown): value is PiState => {
  const state = asObject(value);
  return typeof state?.["sessionId"] === "string" && optional(state["cwd"], (v) => typeof v === "string");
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

function createPiUsageFormat(provider: PiProvider): TranscriptFormat<PiState> {
  return {
    provider,
    usageMarkers: ['"usage"', '"session"'],
    parseLine: (line, state) => {
      try {
        return parsePiRecord(JSON.parse(line), state, provider);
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
