// Ported from T3 Code (MIT, Copyright (c) 2026 T3 Tools Inc.)
// Source: apps/server/src/provider/Drivers/codexUsage.ts
// T3 also resolves service tiers from its own thread history database; Paseo has no such
// history, so requests without a `thread_settings_applied` event bill at the standard tier.
import * as NodePath from "node:path";

import type { TokenTotals } from "../../shared/contracts/usage.js";
import {
  classifyToolCall,
  estimatePayloadTokens,
  isPendingToolMap,
  rememberPendingTool,
  skillNamesInText,
  type ActivityRecord,
  type PendingToolRef,
} from "./activity.js";
import {
  asObject,
  nonEmptyString,
  optional,
  originFields,
  parseTimestampMs,
  type TranscriptFormat,
  type UsageRecord,
  type UsageSpeed,
} from "./records.js";

interface CodexTokenUsage {
  readonly input_tokens: number;
  readonly cached_input_tokens: number;
  readonly cache_write_input_tokens: number;
  readonly output_tokens: number;
  readonly reasoning_output_tokens: number;
  readonly total_tokens: number;
}

const CODEX_USAGE_FIELDS: readonly (keyof CodexTokenUsage)[] = [
  "input_tokens",
  "cached_input_tokens",
  "cache_write_input_tokens",
  "output_tokens",
  "reasoning_output_tokens",
  "total_tokens",
];

const isTokenCount = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0;

function isCodexTokenUsage(value: unknown): value is CodexTokenUsage {
  const usage = asObject(value);
  if (usage === null || !CODEX_USAGE_FIELDS.every((key) => isTokenCount(usage[key]))) return false;
  const valid = usage as unknown as CodexTokenUsage;
  return (
    valid.cached_input_tokens + valid.cache_write_input_tokens <= valid.input_tokens &&
    valid.reasoning_output_tokens <= valid.output_tokens &&
    valid.total_tokens >= valid.input_tokens + valid.output_tokens
  );
}

function readCodexTokenUsage(value: unknown): CodexTokenUsage | null {
  const raw = asObject(value);
  if (raw === null) return null;
  const input = raw["input_tokens"];
  const output = raw["output_tokens"];
  if (typeof input !== "number" || typeof output !== "number") return null;
  const usage = {
    input_tokens: input,
    cached_input_tokens: raw["cached_input_tokens"] === undefined ? 0 : raw["cached_input_tokens"],
    cache_write_input_tokens:
      raw["cache_write_input_tokens"] === undefined ? 0 : raw["cache_write_input_tokens"],
    output_tokens: output,
    reasoning_output_tokens:
      raw["reasoning_output_tokens"] === undefined ? 0 : raw["reasoning_output_tokens"],
    total_tokens: raw["total_tokens"] === undefined ? input + output : raw["total_tokens"],
  };
  return isCodexTokenUsage(usage) ? usage : null;
}

const combineUsage = (
  a: CodexTokenUsage | null,
  b: CodexTokenUsage,
  combine: (x: number, y: number) => number,
) =>
  readCodexTokenUsage(
    Object.fromEntries(CODEX_USAGE_FIELDS.map((key) => [key, combine(a?.[key] ?? 0, b[key])])),
  );

const sameUsage = (a: CodexTokenUsage, b: CodexTokenUsage) =>
  CODEX_USAGE_FIELDS.every((key) => a[key] === b[key]);

// Every move of the baseline dates it, so an older snapshot re-emitted later is never a rewind.
function dateCodexBaseline(state: CodexScanState, timestampMs: number) {
  state.latestCumulativeAtMs = Math.max(state.latestCumulativeAtMs ?? timestampMs, timestampMs);
}

// A zeroed baseline rebases the counters, so the sequence start measured against it is forgotten.
function rebaseCodexUsage(state: CodexScanState, cumulative: CodexTokenUsage, timestampMs: number) {
  state.lastCumulativeUsage = cumulative;
  dateCodexBaseline(state, timestampMs);
  delete state.unreportedRequests;
  if (cumulative.input_tokens + cumulative.output_tokens === 0) delete state.sequenceStartSignature;
}

function advanceCodexUsage(previous: CodexTokenUsage | null, last: CodexTokenUsage) {
  return combineUsage(previous, last, (x, y) => x + y);
}

// What a request is billed as is fixed when it is read, not when a later snapshot reconciles it.
interface CodexRequestAttribution {
  readonly timestampMs: number;
  readonly model: string;
  readonly speed: UsageSpeed;
}
interface CodexUnreportedRequest extends CodexRequestAttribution {
  readonly usage: CodexTokenUsage;
}

// An interrupted turn can end before a snapshot reports its last request. Bill those requests only
// when the `token_usage_record`s since the previous snapshot explain the whole gap; `last` is the
// final one.
function unreportedRequests(
  previous: CodexTokenUsage | null,
  cumulative: CodexTokenUsage,
  last: CodexTokenUsage,
  pending: readonly CodexUnreportedRequest[] | undefined,
) {
  if (
    previous === null ||
    pending === undefined ||
    CODEX_USAGE_FIELDS.some(
      (key) =>
        cumulative[key] - previous[key] !==
        pending.reduce((sum, request) => sum + request.usage[key], 0),
    )
  ) {
    return null;
  }
  const final = pending.at(-1)!;
  const remainder = combineUsage(final.usage, last, (x, y) => x - y);
  if (remainder === null) return null;
  return [...pending.slice(0, -1), { ...final, usage: remainder }].filter(
    (request) => request.usage.input_tokens + request.usage.output_tokens > 0,
  );
}

// A rewound snapshot vouches only for the request it reports, so the anonymous requests read before
// it can be neither billed nor ruled out as that request's prefix.
function discardedRequests(
  pending: readonly CodexUnreportedRequest[] | undefined,
  last: CodexTokenUsage,
) {
  const final = pending?.at(-1);
  if (pending === undefined || final === undefined) return 0;
  return pending.length - (sameUsage(final.usage, last) ? 1 : 0);
}

/**
 * Codex `token_count` events carry no model or service tier, so both are carried forward: the model
 * from the most recent `turn_context`, the tier from the most recent `thread_settings_applied`.
 */
export interface CodexScanState {
  model: string;
  speed: UsageSpeed;
  sessionId: string;
  /** Both are absent in states saved before they were kept. */
  cwd?: string;
  parentSessionId?: string;
  lastUsageSignature: string | null;
  lastCumulativeUsage: CodexTokenUsage | null;
  sequenceStartSignature?: string;
  latestCumulativeAtMs?: number;
  /** `token_usage_record` usage since the last cumulative snapshot, one entry per record. */
  unreportedRequests?: CodexUnreportedRequest[];
  requestLedgerActive?: boolean;
  malformedRecords: number;
  malformedRecordTimestamps?: number[];
  sawSessionMeta: boolean;
  suppressingForkCopies: boolean;
  forkCopyAnchorMs: number;
  /** Maps recent Codex tool call IDs to their classified tool for error matching. */
  pendingTools?: Record<string, PendingToolRef>;
}

export function initialCodexScanState(): CodexScanState {
  return {
    model: "",
    speed: "standard",
    sessionId: "",
    lastUsageSignature: null,
    lastCumulativeUsage: null,
    malformedRecords: 0,
    sawSessionMeta: false,
    suppressingForkCopies: false,
    forkCopyAnchorMs: 0,
  };
}

const SPEEDS: readonly unknown[] = ["standard", "fast", "ultrafast"];

function isUnreportedRequest(value: unknown): value is CodexUnreportedRequest {
  const request = asObject(value);
  return (
    request !== null &&
    Number.isFinite(request["timestampMs"]) &&
    typeof request["model"] === "string" &&
    SPEEDS.includes(request["speed"]) &&
    isCodexTokenUsage(request["usage"])
  );
}

function isCodexScanState(value: unknown): value is CodexScanState {
  const state = asObject(value);
  return (
    state !== null &&
    typeof state["model"] === "string" &&
    SPEEDS.includes(state["speed"]) &&
    typeof state["sessionId"] === "string" &&
    optional(state["cwd"], (v) => typeof v === "string") &&
    optional(state["parentSessionId"], (v) => typeof v === "string") &&
    (state["lastUsageSignature"] === null || typeof state["lastUsageSignature"] === "string") &&
    (state["lastCumulativeUsage"] === null || isCodexTokenUsage(state["lastCumulativeUsage"])) &&
    optional(state["sequenceStartSignature"], (v) => typeof v === "string") &&
    optional(state["latestCumulativeAtMs"], Number.isFinite) &&
    optional(
      state["unreportedRequests"],
      (v) => Array.isArray(v) && v.every(isUnreportedRequest),
    ) &&
    optional(state["requestLedgerActive"], (v) => typeof v === "boolean") &&
    isTokenCount(state["malformedRecords"]) &&
    optional(
      state["malformedRecordTimestamps"],
      (v) => Array.isArray(v) && v.every(Number.isFinite),
    ) &&
    typeof state["sawSessionMeta"] === "boolean" &&
    typeof state["suppressingForkCopies"] === "boolean" &&
    Number.isFinite(state["forkCopyAnchorMs"]) &&
    optional(state["pendingTools"], isPendingToolMap)
  );
}

/** Forks copy and restamp parent history in a burst (0-40ms gaps); genuine child usage follows a model turn (5s+ observed). */
const FORK_COPY_MAX_GAP_MS = 1000;

/** A fork names its origin; a subagent thread names the thread that spawned it. */
function parentThreadId(payload: Record<string, unknown>): string | undefined {
  const subagent = asObject(asObject(payload["source"])?.["subagent"]);
  const spawn = asObject(subagent?.["thread_spawn"]);
  return nonEmptyString(payload["forked_from_id"]) ?? nonEmptyString(spawn?.["parent_thread_id"]);
}

// The first usage line past the copied burst ends suppression for the rest of the rollout.
function isForkCopy(state: CodexScanState, timestampMs: number): boolean {
  if (!state.suppressingForkCopies) return false;
  if (timestampMs - state.forkCopyAnchorMs < FORK_COPY_MAX_GAP_MS) {
    state.forkCopyAnchorMs = timestampMs;
    return true;
  }
  state.suppressingForkCopies = false;
  state.lastUsageSignature = null;
  return false;
}

/**
 * Identified request-ledger entries report spending independently of context snapshots.
 * Legacy snapshots validate request deltas against cumulative counters.
 */
export function parseCodexLine(line: string, state: CodexScanState): readonly UsageRecord[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch {
    return [];
  }
  const record = asObject(parsed);
  const payload = asObject(record?.["payload"]);
  if (record === null || payload === null) return [];
  switch (record["type"]) {
    case "session_meta":
      readSessionMeta(record, payload, state);
      return [];
    case "turn_context":
      state.requestLedgerActive = false;
      if (typeof payload["model"] === "string") state.model = payload["model"];
      return [];
    case "token_usage_record":
      return readRequestRecord(record, payload, state);
  }
  if (payload["type"] === "thread_settings_applied") {
    const settings = asObject(payload["thread_settings"]);
    if (settings !== null) state.speed = codexSpeed(settings["service_tier"]);
    return [];
  }
  if (payload["type"] !== "token_count") return [];
  return readTokenCount(record, payload, state);
}

function readSessionMeta(
  record: Record<string, unknown>,
  payload: Record<string, unknown>,
  state: CodexScanState,
) {
  // Only the first meta identifies this session; copied ancestor metas would misattribute later records.
  if (state.sawSessionMeta) return;
  state.sawSessionMeta = true;
  const id = payload["id"] ?? payload["session_id"];
  if (typeof id === "string") state.sessionId = id;
  const cwd = nonEmptyString(payload["cwd"]);
  if (cwd !== undefined) state.cwd = cwd;
  const parent = parentThreadId(payload);
  if (parent !== undefined) state.parentSessionId = parent;
  const metaTimestampMs = parseTimestampMs(record["timestamp"]);
  if (metaTimestampMs !== null && parent !== undefined) {
    state.suppressingForkCopies = true;
    state.forkCopyAnchorMs = metaTimestampMs;
  }
}

// Request ledgers include spending that context snapshots can omit.
function readRequestRecord(
  record: Record<string, unknown>,
  payload: Record<string, unknown>,
  state: CodexScanState,
): readonly UsageRecord[] {
  const timestampMs = parseTimestampMs(record["timestamp"]);
  const usage = readCodexTokenUsage(payload["usage"]);
  if (timestampMs === null || usage === null || state.model.length === 0) return [];
  // Copied history is already billed in the parent.
  if (isForkCopy(state, timestampMs)) return [];
  const responseId = payload["response_id"];
  if (typeof responseId === "string" && responseId.length > 0) {
    const pending = state.unreportedRequests ?? [];
    state.requestLedgerActive = true;
    for (const request of pending) {
      state.lastCumulativeUsage = advanceCodexUsage(state.lastCumulativeUsage, request.usage);
    }
    state.lastCumulativeUsage = advanceCodexUsage(state.lastCumulativeUsage, usage);
    dateCodexBaseline(state, timestampMs);
    delete state.unreportedRequests;
    return [
      ...pending.map((request) => codexRequestRecord(state, request.usage, request)),
      {
        ...codexRequestRecord(state, usage, codexAttribution(state, timestampMs)),
        dedupeKey: JSON.stringify(["codex", state.sessionId, responseId]),
      },
    ];
  }
  state.requestLedgerActive = false;
  (state.unreportedRequests ??= []).push({ ...codexAttribution(state, timestampMs), usage });
  return [];
}

function readTokenCount(
  record: Record<string, unknown>,
  payload: Record<string, unknown>,
  state: CodexScanState,
): readonly UsageRecord[] {
  const info = asObject(payload["info"]);
  if (info === null) return [];

  // Codex may re-emit these counters after the model or timestamp becomes available.
  const timestampMs = parseTimestampMs(record["timestamp"]);
  if (timestampMs === null || state.model.length === 0) return [];

  const last = readCodexTokenUsage(info["last_token_usage"]);
  const rawCumulative = info["total_token_usage"];
  const hasCumulative = rawCumulative !== undefined && rawCumulative !== null;
  const cumulative = hasCumulative ? readCodexTokenUsage(rawCumulative) : null;

  if (isForkCopy(state, timestampMs)) {
    // Copied history is already billed in the parent, but establishes the child's baseline.
    const signature = last === null ? null : JSON.stringify(last);
    if (cumulative !== null) rebaseCodexUsage(state, cumulative, timestampMs);
    else if (!hasCumulative && last !== null && signature !== state.lastUsageSignature) {
      state.lastCumulativeUsage = advanceCodexUsage(state.lastCumulativeUsage, last);
      dateCodexBaseline(state, timestampMs);
    }
    state.lastUsageSignature = signature;
    return [];
  }

  // Context snapshots can rewind on resume and omit compaction spending; identified requests are authoritative.
  if (state.requestLedgerActive) {
    if (cumulative !== null) rebaseCodexUsage(state, cumulative, timestampMs);
    return [];
  }

  const previous = state.lastCumulativeUsage;
  const latestCumulativeAtMs = state.latestCumulativeAtMs;
  const pending = state.unreportedRequests;
  // A valid snapshot remains the next baseline even when its paired request is malformed.
  if (cumulative !== null) rebaseCodexUsage(state, cumulative, timestampMs);
  if (last === null || (hasCumulative && cumulative === null)) {
    noteMalformedRecord(state, timestampMs);
    return [];
  }

  // Zero-component counters report context size, not a request: fill_to_context_window, or the
  // post-compaction marker whose total is the new context size (its cumulative may reset to zero).
  if (last.input_tokens + last.output_tokens === 0) {
    state.lastUsageSignature = null;
    return [];
  }

  if (cumulative !== null && previous !== null && sameUsage(cumulative, previous)) return [];

  if (last.total_tokens !== last.input_tokens + last.output_tokens) {
    noteMalformedRecord(state, timestampMs);
    return [];
  }

  const signature = JSON.stringify(last);
  let unreported: readonly CodexUnreportedRequest[] = [];
  if (cumulative !== null) {
    const reconciled = reconcileSnapshot(state, {
      timestampMs,
      last,
      cumulative,
      previous,
      latestCumulativeAtMs,
      pending,
    });
    if (reconciled === null) return [];
    unreported = reconciled;
  } else {
    if (signature === state.lastUsageSignature) return [];
    // Advance expected totals for billed legacy requests so a cumulative re-emission is stale.
    const advanced = advanceCodexUsage(previous, last);
    if (advanced === null) {
      noteMalformedRecord(state, timestampMs);
      return [];
    }
    state.lastCumulativeUsage = advanced;
    dateCodexBaseline(state, timestampMs);
  }
  state.lastUsageSignature = signature;

  return [
    ...unreported.map((request) => codexRequestRecord(state, request.usage, request)),
    codexRequestRecord(state, last, codexAttribution(state, timestampMs)),
  ];
}

interface Snapshot {
  readonly timestampMs: number;
  readonly last: CodexTokenUsage;
  readonly cumulative: CodexTokenUsage;
  readonly previous: CodexTokenUsage | null;
  readonly latestCumulativeAtMs: number | undefined;
  readonly pending: readonly CodexUnreportedRequest[] | undefined;
}

/** Returns the earlier unreported requests to bill with `last`, or null when `last` is not billed. */
function reconcileSnapshot(
  state: CodexScanState,
  { timestampMs, last, cumulative, previous, latestCumulativeAtMs, pending }: Snapshot,
): readonly CodexUnreportedRequest[] | null {
  // A session resumed in a new Codex process restarts its cumulative counters at this request.
  const restarted = sameUsage(cumulative, last);
  const sequenceStart = JSON.stringify([timestampMs, last]);
  // Only the same event is a replay; a later request can restart with identical counters.
  if (restarted && sequenceStart === state.sequenceStartSignature) {
    state.lastCumulativeUsage = previous;
    // The retained baseline keeps its own age; one of unknown age must not take the replay's.
    if (latestCumulativeAtMs === undefined) delete state.latestCumulativeAtMs;
    return null;
  }
  // Forks and paginated continuations can inherit totals without copying a counter snapshot, and
  // a later request can continue from an earlier snapshot; a re-emitted old snapshot is not later.
  // Only bill the latest request, and require the unseen prefix to be valid usage too. A baseline
  // of unknown age cannot order the snapshot.
  const lowered =
    previous !== null && CODEX_USAGE_FIELDS.some((key) => cumulative[key] < previous[key]);
  const rewound =
    lowered && latestCumulativeAtMs !== undefined && timestampMs > latestCumulativeAtMs;
  const reconciled =
    previous === null || rewound
      ? combineUsage(cumulative, last, (x, y) => x - y) !== null
      : CODEX_USAGE_FIELDS.every((key) => cumulative[key] - previous[key] === last[key]);
  let unreported: readonly CodexUnreportedRequest[] = [];
  if (!restarted && !reconciled) {
    const bridged = unreportedRequests(previous, cumulative, last, pending);
    if (bridged === null) {
      // A rejected snapshot from before the baseline's time is a replay, not the next baseline.
      // At the baseline's own time only lower counters are one; zeroed counters still rebase.
      const replayed =
        latestCumulativeAtMs !== undefined &&
        (timestampMs < latestCumulativeAtMs ||
          (timestampMs === latestCumulativeAtMs &&
            lowered &&
            cumulative.input_tokens + cumulative.output_tokens > 0));
      if (replayed) {
        state.lastCumulativeUsage = previous;
        if (pending !== undefined) state.unreportedRequests = [...pending];
      }
      noteMalformedRecord(state, timestampMs);
      return null;
    }
    unreported = bridged;
  } else if (!restarted && rewound) {
    noteMalformedRecord(state, timestampMs, discardedRequests(pending, last));
  }
  if (restarted) state.sequenceStartSignature = sequenceStart;
  return unreported;
}

function noteMalformedRecord(state: CodexScanState, timestampMs: number, count = 1) {
  state.malformedRecords += count;
  const timestamps = (state.malformedRecordTimestamps ??= []);
  for (let index = 0; index < count; index++) timestamps.push(timestampMs);
}

function codexAttribution(state: CodexScanState, timestampMs: number): CodexRequestAttribution {
  return { timestampMs, model: state.model, speed: state.speed };
}

function codexRequestRecord(
  state: CodexScanState,
  usage: CodexTokenUsage,
  { timestampMs, model, speed }: CodexRequestAttribution,
): UsageRecord {
  const totals: TokenTotals = {
    // Codex reports `input_tokens` inclusive of the cached portion.
    uncachedInputTokens:
      usage.input_tokens - usage.cached_input_tokens - usage.cache_write_input_tokens,
    cachedInputTokens: usage.cached_input_tokens,
    cacheCreationTokens: usage.cache_write_input_tokens,
    outputTokens: usage.output_tokens,
    // Reported inside output_tokens, surfaced separately for the token mix.
    reasoningTokens: usage.reasoning_output_tokens,
  };
  return {
    provider: "codex",
    timestampMs,
    model,
    sessionId: state.sessionId,
    ...originFields(state.cwd, state.parentSessionId),
    totals,
    reportedCostUsd: null,
    speed,
    dedupeKey: null,
  };
}

/** Missing, default and standard tiers bill as standard; fast aliases priority. */
function codexSpeed(serviceTier: unknown): UsageSpeed {
  if (serviceTier === "priority" || serviceTier === "fast") return "fast";
  if (serviceTier === "ultrafast") return "ultrafast";
  return "standard";
}

function parseCodexToolArgs(payload: Record<string, unknown>): Record<string, unknown> | null {
  const raw = payload["arguments"] ?? payload["input"];
  if (typeof raw === "string") {
    try {
      return asObject(JSON.parse(raw));
    } catch {
      return null;
    }
  }
  return asObject(raw);
}

function extractCodexOutputText(output: unknown): string | null {
  if (typeof output === "string") return output;
  if (Array.isArray(output)) {
    const parts: string[] = [];
    for (const item of output) {
      if (typeof item === "string") {
        parts.push(item);
        continue;
      }
      const obj = asObject(item);
      if (obj === null) continue;
      if (typeof obj["text"] === "string") parts.push(obj["text"]);
    }
    return parts.length > 0 ? parts.join("\n") : null;
  }
  return null;
}

function isCodexToolOutputError(payload: Record<string, unknown>): boolean {
  if (payload["is_error"] === true) return true;
  const output = extractCodexOutputText(payload["output"]);
  if (output === null) return false;
  const trimmed = output.trimStart();
  if (trimmed.startsWith("{")) {
    try {
      const parsed = asObject(JSON.parse(trimmed));
      const exitCode = asObject(parsed?.["metadata"])?.["exit_code"];
      if (typeof exitCode === "number" && exitCode !== 0) return true;
      if (parsed?.["is_error"] === true) return true;
    } catch {
      // Fall through to text heuristics.
    }
  }
  if (/^Script failed\b/i.test(trimmed)) return true;
  return /(?:^|\n)(?:Process exited with code|Exit code:|Command failed with exit code)\s+[1-9]\d*/.test(
    output,
  );
}

function parseCodexDurationMs(item: Record<string, unknown>): number | undefined {
  const direct = item["durationMs"] ?? item["duration_ms"];
  if (typeof direct === "number" && Number.isFinite(direct) && direct >= 0) {
    return Math.round(direct);
  }
  const duration = item["duration"];
  if (typeof duration === "number" && Number.isFinite(duration) && duration >= 0) {
    return Math.round(duration);
  }
  const obj = asObject(duration);
  if (obj !== null) {
    const secs = typeof obj["secs"] === "number" && Number.isFinite(obj["secs"]) ? obj["secs"] : 0;
    const nanos =
      typeof obj["nanos"] === "number" && Number.isFinite(obj["nanos"]) ? obj["nanos"] : 0;
    const ms = Math.round(secs * 1000 + nanos / 1_000_000);
    if (ms >= 0 && (obj["secs"] !== undefined || obj["nanos"] !== undefined)) return ms;
  }
  return undefined;
}

function classifyCodexMcpItem(
  item: Record<string, unknown>,
): { readonly namespace: string; readonly name: string } | null {
  const server = nonEmptyString(item["server"]);
  const rawTool = nonEmptyString(item["tool"]);
  if (server === undefined && rawTool === undefined) return null;

  // Codex Apps connectors (GitHub, Sites, ChatGPT Space, etc.) share server="codex_apps" and
  // distinguish the connector via `appName` + `actionName` (or `tool: "<app>.<action>"`).
  if (server === "codex_apps") {
    const appName = nonEmptyString(item["appName"]);
    const actionName = nonEmptyString(item["actionName"]);
    if (appName !== undefined) {
      const toolName =
        actionName ??
        (rawTool !== undefined && rawTool.includes(".")
          ? rawTool.slice(rawTool.indexOf(".") + 1)
          : rawTool) ??
        appName;
      return { namespace: appName, name: toolName };
    }
    if (rawTool !== undefined) {
      const dot = rawTool.indexOf(".");
      if (dot > 0 && dot < rawTool.length - 1) {
        return { namespace: rawTool.slice(0, dot), name: rawTool.slice(dot + 1) };
      }
    }
  }

  return {
    namespace: server ?? "mcp",
    name: rawTool ?? server ?? "mcp",
  };
}

function parseCodexCompletedItem(
  item: Record<string, unknown>,
  timestampMs: number,
  state: CodexScanState,
  origin: { readonly cwd?: string; readonly parentSessionId?: string },
): readonly ActivityRecord[] {
  const itemType = item["type"];
  const itemId = nonEmptyString(item["id"]) ?? null;
  // Share `codex:tool:<id>` with top-level `function_call` records so items that also appear as
  // top-level calls (e.g. `cua_repl/js`, `clock.sleep`) merge instead of double-counting, while
  // nested `exec-*` sub-calls inside JS `exec` get their own distinct keys.
  const dedupeKey = itemId !== null ? `codex:tool:${itemId}` : null;
  const durationMs = parseCodexDurationMs(item);

  if (itemType === "McpToolCall") {
    const classified = classifyCodexMcpItem(item);
    if (classified === null) return [];
    const result = asObject(item["result"]);
    const isError =
      item["status"] === "failed" ||
      item["status"] === "error" ||
      item["error"] != null ||
      result?.["isError"] === true ||
      result?.["is_error"] === true;
    const estInputTokens = estimatePayloadTokens(item["arguments"]);
    const estOutputTokens = estimatePayloadTokens(item["result"] ?? item["error"]);
    if (itemId !== null && state.pendingTools && itemId in state.pendingTools) {
      state.pendingTools[itemId] = {
        kind: "mcp",
        namespace: classified.namespace,
        name: classified.name,
      };
    }
    return [
      {
        provider: "codex",
        timestampMs,
        sessionId: state.sessionId,
        ...origin,
        kind: "mcp",
        namespace: classified.namespace,
        name: classified.name,
        calls: 1,
        errors: isError ? 1 : 0,
        ...(durationMs === undefined ? {} : { durationMs }),
        ...(estInputTokens > 0 ? { estInputTokens } : {}),
        ...(estOutputTokens > 0 ? { estOutputTokens } : {}),
        dedupeKey,
      },
    ];
  }

  if (itemType === "Extension") {
    const extKind = nonEmptyString(item["kind"]);
    if (extKind === undefined) return [];
    const isError =
      item["status"] === "failed" || item["status"] === "error" || item["error"] != null;
    const estInputTokens = estimatePayloadTokens(item["query"] ?? item["action"]);
    const estOutputTokens = estimatePayloadTokens(item["results"] ?? item["output"]);
    return [
      {
        provider: "codex",
        timestampMs,
        sessionId: state.sessionId,
        ...origin,
        kind: "tool",
        name: extKind,
        calls: 1,
        errors: isError ? 1 : 0,
        ...(durationMs === undefined ? {} : { durationMs }),
        ...(estInputTokens > 0 ? { estInputTokens } : {}),
        ...(estOutputTokens > 0 ? { estOutputTokens } : {}),
        dedupeKey,
      },
    ];
  }

  return [];
}

export function parseCodexActivityLine(
  line: string,
  state: CodexScanState,
): readonly ActivityRecord[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch {
    return [];
  }
  const record = asObject(parsed);
  const payload = asObject(record?.["payload"]);
  if (record === null || payload === null) return [];
  const timestampMs = parseTimestampMs(record["timestamp"]);
  if (timestampMs === null) return [];
  if (state.suppressingForkCopies && timestampMs - state.forkCopyAnchorMs < FORK_COPY_MAX_GAP_MS) {
    return [];
  }

  const origin = originFields(state.cwd, state.parentSessionId);

  if (record["type"] === "event_msg" && payload["type"] === "item_completed") {
    const item = asObject(payload["item"]);
    if (item === null) return [];
    return parseCodexCompletedItem(item, timestampMs, state, origin);
  }

  if (record["type"] !== "response_item") return [];

  const payloadType = payload["type"];

  if (payloadType === "function_call" || payloadType === "custom_tool_call") {
    const rawName = nonEmptyString(payload["name"]);
    if (rawName === undefined) return [];
    const callId = nonEmptyString(payload["call_id"]) ?? null;
    const argsObj = parseCodexToolArgs(payload);
    const items = classifyToolCall(rawName, argsObj);
    // Also detect SKILL.md references inside raw string inputs (e.g. apply_patch or non-JSON args).
    const rawInput =
      typeof payload["input"] === "string"
        ? payload["input"]
        : typeof payload["arguments"] === "string" && argsObj === null
          ? payload["arguments"]
          : null;
    if (rawInput !== null) {
      const seenSkills = new Set(
        items.filter((item) => item.kind === "skill").map((item) => item.name),
      );
      for (const skill of skillNamesInText(rawInput)) {
        if (!seenSkills.has(skill)) {
          seenSkills.add(skill);
          items.push({ kind: "skill", name: skill });
        }
      }
    }
    if (items.length === 0) return [];
    const estInputTokens = estimatePayloadTokens(payload["arguments"] ?? payload["input"]);
    if (callId !== null) {
      const pending = (state.pendingTools ??= {});
      rememberPendingTool(pending, callId, items[0]!);
    }
    return items.map((item, index) => ({
      provider: "codex",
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
            ? `codex:tool:${callId}`
            : `codex:tool:${callId}:${index}`,
    }));
  }

  if (payloadType === "function_call_output" || payloadType === "custom_tool_call_output") {
    const callId = nonEmptyString(payload["call_id"]);
    if (callId === undefined) return [];
    const ref = state.pendingTools?.[callId];
    if (state.pendingTools && callId in state.pendingTools) {
      delete state.pendingTools[callId];
    }
    if (ref === undefined) return [];
    const isError = isCodexToolOutputError(payload);
    const estOutputTokens = estimatePayloadTokens(payload["output"]);
    if (!isError && estOutputTokens === 0) return [];
    return [
      {
        provider: "codex",
        timestampMs,
        sessionId: state.sessionId,
        ...origin,
        kind: ref.kind,
        ...(ref.namespace === undefined ? {} : { namespace: ref.namespace }),
        name: ref.name,
        calls: 0,
        errors: isError ? 1 : 0,
        ...(estOutputTokens > 0 ? { estOutputTokens } : {}),
        dedupeKey: `codex:tool:${callId}`,
      },
    ];
  }

  return [];
}

export const codexUsageFormat: TranscriptFormat<CodexScanState> = {
  provider: "codex",
  // Metadata lines carry model, tier and session even without usage.
  usageMarkers: [
    '"token_count"',
    '"token_usage_record"',
    '"turn_context"',
    '"thread_settings_applied"',
    '"session_meta"',
  ],
  activityMarkers: [
    '"function_call"',
    '"custom_tool_call"',
    '"function_call_output"',
    '"custom_tool_call_output"',
    '"McpToolCall"',
    '"Extension"',
  ],
  parseLine: parseCodexLine,
  parseActivityLine: parseCodexActivityLine,
  state: { initial: initialCodexScanState, isValid: isCodexScanState },
  readMalformedRecords: (state) => state.malformedRecordTimestamps ?? [],
  // A rollout that moved after it was read leaves a copy in both places.
  sharedSessionsAcrossFiles: true,
};

export function codexSessionDirectories(codexHome: string): string[] {
  return [NodePath.join(codexHome, "sessions"), NodePath.join(codexHome, "archived_sessions")];
}

/**
 * `$CODEX_HOME` (else `~/.codex`) `sessions` and `archived_sessions`. T3 reads only `sessions` and
 * keeps archived rollouts through its scan cache; reading the archive gives a fresh cache the same
 * totals, and copies in both places dedupe as shared sessions.
 */
export function codexDirectories(environment: NodeJS.ProcessEnv, home: string): string[] {
  const configured = environment["CODEX_HOME"]?.trim();
  return codexSessionDirectories(
    configured ? NodePath.normalize(configured) : NodePath.join(home, ".codex"),
  );
}
