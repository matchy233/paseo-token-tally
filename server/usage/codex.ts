// Ported from T3 Code (MIT, Copyright (c) 2026 T3 Tools Inc.)
// Source: apps/server/src/provider/Drivers/codexUsage.ts
// T3 also resolves service tiers from its own thread history database; Paseo has no such
// history, so requests without a `thread_settings_applied` event bill at the standard tier.
import * as NodePath from "node:path";

import {
  classifyToolCall,
  estimatePayloadTokens,
  isPendingTools,
  skillNamesInText,
  toolCallRecords,
  toolResultRecords,
  type ActivityRecord,
  type ClassifiedActivity,
  type PendingTools,
} from "./activity.js";
import {
  absentOr,
  asObject,
  isBoolean,
  isCount,
  isString,
  listOf,
  nonEmptyString,
  nullOr,
  parseObject,
  shapeOf,
} from "../json.js";
import {
  parseTimestampMs,
  SPEEDS,
  type LineRecords,
  type TranscriptFormat,
  type UsageRecord,
  type UsageSpeed,
} from "./records.js";

type Fields = Record<string, unknown>;

const USAGE_FIELDS = [
  "input_tokens",
  "cached_input_tokens",
  "cache_write_input_tokens",
  "output_tokens",
  "reasoning_output_tokens",
  "total_tokens",
] as const;

type CodexTokenUsage = Readonly<Record<(typeof USAGE_FIELDS)[number], number>>;

function isCodexTokenUsage(value: unknown): value is CodexTokenUsage {
  const usage = asObject(value);
  if (usage === null || !USAGE_FIELDS.every((field) => isCount(usage[field]))) return false;
  const counts = usage as CodexTokenUsage;
  return (
    counts.cached_input_tokens + counts.cache_write_input_tokens <= counts.input_tokens &&
    counts.reasoning_output_tokens <= counts.output_tokens &&
    counts.total_tokens >= counts.input_tokens + counts.output_tokens
  );
}

function readUsage(value: unknown): CodexTokenUsage | null {
  const {
    input_tokens,
    cached_input_tokens = 0,
    cache_write_input_tokens = 0,
    output_tokens,
    reasoning_output_tokens = 0,
    total_tokens = isCount(input_tokens) && isCount(output_tokens) && input_tokens + output_tokens,
  } = asObject(value) ?? {};
  // Saved states compare the JSON of these counters, so their order is part of the format.
  const usage = {
    input_tokens,
    cached_input_tokens,
    cache_write_input_tokens,
    output_tokens,
    reasoning_output_tokens,
    total_tokens,
  };
  return isCodexTokenUsage(usage) ? usage : null;
}

const combineUsage = (
  a: CodexTokenUsage | null,
  b: CodexTokenUsage,
  combine: (x: number, y: number) => number,
) =>
  readUsage(
    Object.fromEntries(USAGE_FIELDS.map((field) => [field, combine(a?.[field] ?? 0, b[field])])),
  );
const plus = (x: number, y: number) => x + y;
const minus = (x: number, y: number) => x - y;

const sameUsage = (a: CodexTokenUsage, b: CodexTokenUsage) =>
  USAGE_FIELDS.every((field) => a[field] === b[field]);

/** Zero-component counters report a context size or a reset, not a request. */
const isRequest = (usage: CodexTokenUsage) => usage.input_tokens + usage.output_tokens > 0;

/** What a request is billed as is fixed when it is read, not when a later snapshot reconciles it. */
interface CodexRequest {
  readonly timestampMs: number;
  readonly model: string;
  readonly speed: UsageSpeed;
  readonly usage: CodexTokenUsage;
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
  unreportedRequests?: CodexRequest[];
  requestLedgerActive?: boolean;
  malformedRecords: number;
  malformedRecordTimestamps?: number[];
  sawSessionMeta: boolean;
  suppressingForkCopies: boolean;
  forkCopyAnchorMs: number;
  pendingTools?: PendingTools;
}

export const initialCodexScanState = (): CodexScanState => ({
  model: "",
  speed: "standard",
  sessionId: "",
  lastUsageSignature: null,
  lastCumulativeUsage: null,
  malformedRecords: 0,
  sawSessionMeta: false,
  suppressingForkCopies: false,
  forkCopyAnchorMs: 0,
});

const isSpeed = (value: unknown) => SPEEDS.some((speed) => speed === value);

const isCodexScanState = shapeOf<CodexScanState>({
  model: isString,
  speed: isSpeed,
  sessionId: isString,
  cwd: absentOr(isString),
  parentSessionId: absentOr(isString),
  lastUsageSignature: nullOr(isString),
  lastCumulativeUsage: nullOr(isCodexTokenUsage),
  sequenceStartSignature: absentOr(isString),
  latestCumulativeAtMs: absentOr(Number.isFinite),
  unreportedRequests: absentOr(
    listOf(
      shapeOf<CodexRequest>({
        timestampMs: Number.isFinite,
        model: isString,
        speed: isSpeed,
        usage: isCodexTokenUsage,
      }),
    ),
  ),
  requestLedgerActive: absentOr(isBoolean),
  malformedRecords: isCount,
  malformedRecordTimestamps: absentOr(listOf(Number.isFinite)),
  sawSessionMeta: isBoolean,
  suppressingForkCopies: isBoolean,
  forkCopyAnchorMs: Number.isFinite,
  pendingTools: absentOr(isPendingTools),
});

const requestAt = (state: CodexScanState, timestampMs: number, usage: CodexTokenUsage) =>
  ({ timestampMs, model: state.model, speed: state.speed, usage }) satisfies CodexRequest;

const billed = (
  { sessionId, cwd, parentSessionId }: CodexScanState,
  { timestampMs, model, speed, usage }: CodexRequest,
  dedupeKey: string | null = null,
): UsageRecord => ({
  provider: "codex",
  timestampMs,
  model,
  sessionId,
  cwd,
  parentSessionId,
  totals: {
    // Codex reports `input_tokens` inclusive of the cached portion.
    uncachedInputTokens:
      usage.input_tokens - usage.cached_input_tokens - usage.cache_write_input_tokens,
    cachedInputTokens: usage.cached_input_tokens,
    cacheCreationTokens: usage.cache_write_input_tokens,
    outputTokens: usage.output_tokens,
    // Reported inside output_tokens, surfaced separately for the token mix.
    reasoningTokens: usage.reasoning_output_tokens,
  },
  reportedCostUsd: null,
  speed,
  dedupeKey,
});

function noteMalformed(state: CodexScanState, timestampMs: number, count = 1): UsageRecord[] {
  state.malformedRecords += count;
  const timestamps = (state.malformedRecordTimestamps ??= []);
  for (let index = 0; index < count; index++) timestamps.push(timestampMs);
  return [];
}

// Every move of the baseline dates it, so an older snapshot re-emitted later is never a rewind.
function dateBaseline(state: CodexScanState, timestampMs: number) {
  state.latestCumulativeAtMs = Math.max(state.latestCumulativeAtMs ?? timestampMs, timestampMs);
}

function addToBaseline(state: CodexScanState, usage: CodexTokenUsage, timestampMs: number) {
  state.lastCumulativeUsage = combineUsage(state.lastCumulativeUsage, usage, plus);
  dateBaseline(state, timestampMs);
}

// A zeroed baseline rebases the counters, so the sequence start measured against it is forgotten.
function rebase(state: CodexScanState, cumulative: CodexTokenUsage, timestampMs: number) {
  state.lastCumulativeUsage = cumulative;
  dateBaseline(state, timestampMs);
  delete state.unreportedRequests;
  if (!isRequest(cumulative)) delete state.sequenceStartSignature;
}

/** Forks copy and restamp parent history in a burst (0-40ms gaps); genuine child usage follows a model turn (5s+ observed). */
const FORK_COPY_MAX_GAP_MS = 1000;

const inForkBurst = (state: CodexScanState, timestampMs: number) =>
  state.suppressingForkCopies && timestampMs - state.forkCopyAnchorMs < FORK_COPY_MAX_GAP_MS;

// The first usage line past the copied burst ends suppression for the rest of the rollout.
function isForkCopy(state: CodexScanState, timestampMs: number): boolean {
  if (inForkBurst(state, timestampMs)) {
    state.forkCopyAnchorMs = timestampMs;
    return true;
  }
  if (state.suppressingForkCopies) state.lastUsageSignature = null;
  state.suppressingForkCopies = false;
  return false;
}

/** A fork names its origin; a subagent thread names the thread that spawned it. */
function parentThreadId(payload: Fields): string | undefined {
  const spawn = asObject(asObject(asObject(payload["source"])?.["subagent"])?.["thread_spawn"]);
  return nonEmptyString(payload["forked_from_id"]) ?? nonEmptyString(spawn?.["parent_thread_id"]);
}

function readSessionMeta(payload: Fields, timestampMs: number | null, state: CodexScanState) {
  // Only the first meta identifies this session; copied ancestor metas would misattribute later records.
  if (state.sawSessionMeta) return;
  state.sawSessionMeta = true;
  const id = payload["id"] ?? payload["session_id"];
  if (isString(id)) state.sessionId = id;
  state.cwd = nonEmptyString(payload["cwd"]) ?? state.cwd;
  const parent = parentThreadId(payload);
  if (parent === undefined) return;
  state.parentSessionId = parent;
  if (timestampMs === null) return;
  state.suppressingForkCopies = true;
  state.forkCopyAnchorMs = timestampMs;
}

/**
 * Request-ledger entries report spending independently of context snapshots, which can omit some.
 * One without a response id waits for the snapshot that covers it.
 */
function readRequestRecord(payload: Fields, timestampMs: number, state: CodexScanState) {
  const usage = readUsage(payload["usage"]);
  if (usage === null || state.model === "") return [];
  // Copied history is already billed in the parent.
  if (isForkCopy(state, timestampMs)) return [];
  const request = requestAt(state, timestampMs, usage);
  const pending = state.unreportedRequests ?? [];
  const responseId = nonEmptyString(payload["response_id"]);
  state.requestLedgerActive = responseId !== undefined;
  if (responseId === undefined) {
    state.unreportedRequests = [...pending, request];
    return [];
  }
  for (const { usage: spent } of [...pending, request]) addToBaseline(state, spent, timestampMs);
  delete state.unreportedRequests;
  return [
    ...pending.map((earlier) => billed(state, earlier)),
    billed(state, request, JSON.stringify(["codex", state.sessionId, responseId])),
  ];
}

/** Legacy snapshots validate request deltas against cumulative counters. */
function readTokenCount(payload: Fields, timestampMs: number, state: CodexScanState) {
  const info = asObject(payload["info"]);
  // Codex may re-emit these counters after the model becomes available.
  if (info === null || state.model === "") return [];
  const last = readUsage(info["last_token_usage"]);
  const hasCumulative = info["total_token_usage"] != null;
  const cumulative = readUsage(info["total_token_usage"]);
  const signature = last && JSON.stringify(last);

  if (isForkCopy(state, timestampMs)) {
    // Copied history is already billed in the parent, but establishes the child's baseline.
    if (cumulative !== null) rebase(state, cumulative, timestampMs);
    else if (!hasCumulative && last !== null && signature !== state.lastUsageSignature) {
      addToBaseline(state, last, timestampMs);
    }
    state.lastUsageSignature = signature;
    return [];
  }

  // A valid snapshot remains the next baseline even when its paired request is malformed.
  const before = { ...state };
  if (cumulative !== null) rebase(state, cumulative, timestampMs);
  // Context snapshots can rewind on resume and omit compaction spending; identified requests are authoritative.
  if (state.requestLedgerActive) return [];
  if (last === null || (hasCumulative && cumulative === null)) {
    return noteMalformed(state, timestampMs);
  }
  // fill_to_context_window, or the post-compaction marker whose total is the new context size
  // (its cumulative may reset to zero).
  if (!isRequest(last)) {
    state.lastUsageSignature = null;
    return [];
  }
  const previous = before.lastCumulativeUsage;
  if (cumulative !== null && previous !== null && sameUsage(cumulative, previous)) return [];
  if (last.total_tokens !== last.input_tokens + last.output_tokens) {
    return noteMalformed(state, timestampMs);
  }

  let unreported: readonly CodexRequest[] | null = [];
  if (cumulative !== null) {
    unreported = reconcileSnapshot(state, before, timestampMs, last, cumulative);
    if (unreported === null) return [];
  } else {
    if (signature === state.lastUsageSignature) return [];
    // Advance expected totals for billed legacy requests so a cumulative re-emission is stale.
    if (combineUsage(previous, last, plus) === null) return noteMalformed(state, timestampMs);
    addToBaseline(state, last, timestampMs);
  }
  state.lastUsageSignature = signature;
  return [...unreported, requestAt(state, timestampMs, last)].map((request) =>
    billed(state, request),
  );
}

/** Returns the earlier unreported requests to bill with `last`, or null when `last` is not billed. */
function reconcileSnapshot(
  state: CodexScanState,
  before: Readonly<CodexScanState>,
  timestampMs: number,
  last: CodexTokenUsage,
  cumulative: CodexTokenUsage,
): readonly CodexRequest[] | null {
  const { lastCumulativeUsage: previous, latestCumulativeAtMs, unreportedRequests } = before;
  // A session resumed in a new Codex process restarts its cumulative counters at this request.
  if (sameUsage(cumulative, last)) {
    const sequenceStart = JSON.stringify([timestampMs, last]);
    // Only the same event is a replay; a later request can restart with identical counters.
    if (sequenceStart !== state.sequenceStartSignature) {
      state.sequenceStartSignature = sequenceStart;
      return [];
    }
    state.lastCumulativeUsage = previous;
    // The retained baseline keeps its own age; one of unknown age must not take the replay's.
    if (latestCumulativeAtMs === undefined) delete state.latestCumulativeAtMs;
    return null;
  }
  // Forks and paginated continuations can inherit totals without copying a counter snapshot, and
  // a later request can continue from an earlier snapshot; a re-emitted old snapshot is not later.
  // Only bill the latest request, and require the unseen prefix to be valid usage too. A baseline
  // of unknown age cannot order the snapshot.
  const lowered = previous !== null && USAGE_FIELDS.some((key) => cumulative[key] < previous[key]);
  const rewound =
    lowered && latestCumulativeAtMs !== undefined && timestampMs > latestCumulativeAtMs;
  const reconciled =
    previous === null || rewound
      ? combineUsage(cumulative, last, minus) !== null
      : USAGE_FIELDS.every((key) => cumulative[key] - previous[key] === last[key]);
  if (reconciled) {
    // A rewound snapshot vouches only for the request it reports, so the anonymous requests read
    // before it can be neither billed nor ruled out as that request's prefix.
    const final = unreportedRequests?.at(-1);
    if (rewound && unreportedRequests !== undefined && final !== undefined) {
      const discarded = unreportedRequests.length - (sameUsage(final.usage, last) ? 1 : 0);
      noteMalformed(state, timestampMs, discarded);
    }
    return [];
  }
  const bridged = bridgeGap(previous, cumulative, last, unreportedRequests);
  if (bridged !== null) return bridged;
  // A rejected snapshot from before the baseline's time is a replay, not the next baseline.
  // At the baseline's own time only lower counters are one; zeroed counters still rebase.
  if (
    latestCumulativeAtMs !== undefined &&
    (timestampMs < latestCumulativeAtMs ||
      (timestampMs === latestCumulativeAtMs && lowered && isRequest(cumulative)))
  ) {
    state.lastCumulativeUsage = previous;
    if (unreportedRequests !== undefined) state.unreportedRequests = [...unreportedRequests];
  }
  noteMalformed(state, timestampMs);
  return null;
}

// An interrupted turn can end before a snapshot reports its last request. Bill those requests only
// when the `token_usage_record`s since the previous snapshot explain the whole gap; `last` is the
// final one.
function bridgeGap(
  previous: CodexTokenUsage | null,
  cumulative: CodexTokenUsage,
  last: CodexTokenUsage,
  requests: readonly CodexRequest[] = [],
): readonly CodexRequest[] | null {
  const final = requests.at(-1);
  if (previous === null || final === undefined) return null;
  const explained = USAGE_FIELDS.every(
    (key) =>
      cumulative[key] - previous[key] ===
      requests.reduce((sum, request) => sum + request.usage[key], 0),
  );
  const usage = explained ? combineUsage(final.usage, last, minus) : null;
  return (
    usage && [...requests.slice(0, -1), { ...final, usage }].filter((item) => isRequest(item.usage))
  );
}

/** Missing, default and standard tiers bill as standard; fast aliases priority. */
function speedOf(serviceTier: unknown): UsageSpeed {
  if (serviceTier === "priority" || serviceTier === "fast") return "fast";
  return serviceTier === "ultrafast" ? "ultrafast" : "standard";
}

type ToolOrigin = Parameters<typeof toolCallRecords>[0];

function readToolCall(payload: Fields, origin: ToolOrigin, state: CodexScanState) {
  const name = nonEmptyString(payload["name"]);
  if (name === undefined) return [];
  const { arguments: args, input } = payload;
  const given = args ?? input;
  const fields = isString(given) ? parseObject(given) : asObject(given);
  const items = classifyToolCall(name, fields);
  // Raw string inputs (e.g. apply_patch or non-JSON args) can name a SKILL.md as well.
  const text = isString(input) ? input : isString(args) && fields === null ? args : "";
  for (const skill of skillNamesInText(text)) {
    if (!items.some((item) => item.kind === "skill" && item.name === skill)) {
      items.push({ kind: "skill", name: skill });
    }
  }
  return toolCallRecords(origin, state, nonEmptyString(payload["call_id"]) ?? null, items, given);
}

function isFailedOutput({ is_error: isError, output }: Fields): boolean {
  const parts = Array.isArray(output)
    ? output.map((part) => (isString(part) ? part : asObject(part)?.["text"]))
    : [output];
  const text = parts.filter(isString).join("\n");
  const trimmed = text.trimStart();
  const result = trimmed.startsWith("{") ? parseObject(trimmed) : null;
  const exitCode = asObject(result?.["metadata"])?.["exit_code"];
  return (
    isError === true ||
    result?.["is_error"] === true ||
    (typeof exitCode === "number" && exitCode !== 0) ||
    /^Script failed\b/i.test(trimmed) ||
    /(?:^|\n)(?:Process exited with code|Exit code:|Command failed with exit code)\s+[1-9]\d*/.test(
      text,
    )
  );
}

function readDurationMs(item: Fields): number | undefined {
  const { duration } = item;
  for (const value of [item["durationMs"] ?? item["duration_ms"], duration]) {
    if (Number.isFinite(value) && Number(value) >= 0) return Math.round(Number(value));
  }
  const { secs, nanos } = asObject(duration) ?? {};
  if (secs === undefined && nanos === undefined) return undefined;
  const finite = (value: unknown) => (Number.isFinite(value) ? Number(value) : 0);
  const ms = Math.round(finite(secs) * 1000 + finite(nanos) / 1_000_000);
  return ms >= 0 ? ms : undefined;
}

function classifyMcpItem(item: Fields): ClassifiedActivity | null {
  const server = nonEmptyString(item["server"]);
  const tool = nonEmptyString(item["tool"]);
  // Codex Apps connectors (GitHub, Sites, ChatGPT Space, etc.) share server="codex_apps" and
  // distinguish the connector via `appName` + `actionName` (or `tool: "<app>.<action>"`).
  if (server === "codex_apps") {
    const app = nonEmptyString(item["appName"]);
    const dot = tool?.indexOf(".") ?? -1;
    if (app !== undefined) {
      const name = nonEmptyString(item["actionName"]) ?? tool?.slice(dot + 1) ?? app;
      return { kind: "mcp", namespace: app, name };
    }
    if (tool !== undefined && dot > 0 && dot < tool.length - 1) {
      return { kind: "mcp", namespace: tool.slice(0, dot), name: tool.slice(dot + 1) };
    }
  }
  if (server === undefined && tool === undefined) return null;
  return { kind: "mcp", namespace: server ?? "mcp", name: tool ?? server ?? "mcp" };
}

function readCompletedItem(item: Fields, origin: ToolOrigin, state: CodexScanState) {
  const id = nonEmptyString(item["id"]);
  const completed = (
    activity: ClassifiedActivity,
    input: unknown,
    output: unknown,
    failed: boolean,
  ): ActivityRecord[] => {
    const { status, error } = item;
    const isError = failed || status === "failed" || status === "error" || error != null;
    return [
      {
        ...origin,
        ...activity,
        calls: 1,
        errors: isError ? 1 : 0,
        durationMs: readDurationMs(item),
        estInputTokens: estimatePayloadTokens(input) || undefined,
        estOutputTokens: estimatePayloadTokens(output) || undefined,
        // Share `codex:tool:<id>` with top-level `function_call` records so items that also appear as
        // top-level calls (e.g. `cua_repl/js`, `clock.sleep`) merge instead of double-counting, while
        // nested `exec-*` sub-calls inside JS `exec` get their own distinct keys.
        dedupeKey: id === undefined ? null : `codex:tool:${id}`,
      },
    ];
  };
  if (item["type"] === "McpToolCall") {
    const activity = classifyMcpItem(item);
    if (activity === null) return [];
    if (id !== undefined && state.pendingTools && id in state.pendingTools) {
      state.pendingTools[id] = activity;
    }
    const result = asObject(item["result"]);
    const failed = result?.["isError"] === true || result?.["is_error"] === true;
    return completed(activity, item["arguments"], item["result"] ?? item["error"], failed);
  }
  const name = nonEmptyString(item["kind"]);
  if (item["type"] !== "Extension" || name === undefined) return [];
  const input = item["query"] ?? item["action"];
  return completed({ kind: "tool", name }, input, item["results"] ?? item["output"], false);
}

function readActivity(entry: Fields, payload: Fields, timestampMs: number, state: CodexScanState) {
  if (inForkBurst(state, timestampMs)) return [];
  const { sessionId, cwd, parentSessionId } = state;
  const origin = { provider: "codex", timestampMs, sessionId, cwd, parentSessionId } as const;
  if (entry["type"] === "event_msg" && payload["type"] === "item_completed") {
    return readCompletedItem(asObject(payload["item"]) ?? {}, origin, state);
  }
  if (entry["type"] !== "response_item") return [];
  switch (payload["type"]) {
    case "function_call":
    case "custom_tool_call":
      return readToolCall(payload, origin, state);
    case "function_call_output":
    case "custom_tool_call_output": {
      const id = nonEmptyString(payload["call_id"]);
      if (id === undefined) return [];
      return toolResultRecords(origin, state, id, isFailedOutput(payload), payload["output"]);
    }
  }
  return [];
}

function parse(entry: Fields, state: CodexScanState): LineRecords {
  const payload = asObject(entry["payload"]);
  if (payload === null) return {};
  const timestampMs = parseTimestampMs(entry["timestamp"]);
  if (entry["type"] === "session_meta") {
    readSessionMeta(payload, timestampMs, state);
  } else if (entry["type"] === "turn_context") {
    state.requestLedgerActive = false;
    if (isString(payload["model"])) state.model = payload["model"];
  } else if (entry["type"] === "token_usage_record") {
    return timestampMs === null ? {} : { records: readRequestRecord(payload, timestampMs, state) };
  } else if (payload["type"] === "thread_settings_applied") {
    const settings = asObject(payload["thread_settings"]);
    if (settings !== null) state.speed = speedOf(settings["service_tier"]);
  } else if (timestampMs !== null) {
    return payload["type"] === "token_count"
      ? { records: readTokenCount(payload, timestampMs, state) }
      : { activities: readActivity(entry, payload, timestampMs, state) };
  }
  return {};
}

export const codexUsageFormat: TranscriptFormat<CodexScanState> = {
  provider: "codex",
  // Metadata lines carry model, tier and session even without usage.
  marker:
    /"(token_count|token_usage_record|turn_context|thread_settings_applied|session_meta|(custom_tool|function)_call(_output)?|McpToolCall|Extension)"/,
  initial: initialCodexScanState,
  isState: isCodexScanState,
  parse,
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
