// Ported from T3 Code (MIT, Copyright (c) 2026 T3 Tools Inc.)
// Source: apps/server/src/provider/Drivers/codexUsage.ts
// T3 also resolves service tiers from its own thread history database; Paseo has no such
// history, so requests without a `thread_settings_applied` event bill at the standard tier.
import * as NodeFS from "node:fs/promises";
import * as NodePath from "node:path";

import type { TokenTotals } from "../../shared/usage.js";
import {
  asObject,
  nonEmptyString,
  optional,
  originFields,
  parseTimestampMs,
  totalTokens,
  type TranscriptFormat,
  type UsageRecord,
  type UsageSpeed,
} from "./records.js";
import type { ScanCache } from "./scanCache.js";
import type { ScannedDir } from "./transcriptScan.js";
import { readTranscriptRecords } from "./transcripts.js";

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
    Number.isFinite(state["forkCopyAnchorMs"])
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
  parseLine: parseCodexLine,
  state: { initial: initialCodexScanState, isValid: isCodexScanState },
  readMalformedRecords: (state) => state.malformedRecordTimestamps ?? [],
  // A rollout that moved after it was read leaves a copy in both places.
  sharedSessionsAcrossFiles: true,
};

// A fork copies its parent's history at the moment it starts. Normally that copy is suppressed
// because the parent rollout has the real records, but when the parent file is gone the fork copy
// is the only surviving record. Rebuild the parent's usage from the fork that copied the most
// history, attributing it to the parent session so it is billed once.
interface ForkRecoveryState {
  ready: boolean;
  active: boolean;
  anchorMs: number;
  parentId: string;
  parent: CodexScanState;
}

const CODEX_FORK_RECOVERY_FORMAT: TranscriptFormat<ForkRecoveryState> = {
  provider: "codex",
  usageMarkers: [
    '"session_meta"',
    '"turn_context"',
    '"thread_settings_applied"',
    '"token_count"',
    '"token_usage_record"',
  ],
  parseLine: parseForkRecoveryLine,
  state: {
    initial: () => ({
      ready: false,
      active: false,
      anchorMs: 0,
      parentId: "",
      parent: initialCodexScanState(),
    }),
    isValid: (value): value is ForkRecoveryState => asObject(value) !== null,
  },
};

function parseForkRecoveryLine(
  line: string,
  state: ForkRecoveryState,
): readonly UsageRecord[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch {
    return [];
  }
  const record = asObject(parsed);
  const payload = asObject(record?.["payload"]);
  if (record === null || payload === null) return [];

  if (!state.ready) {
    // Only the rollout's own first meta names its parent; copied ancestor metas come later.
    if (record["type"] !== "session_meta") return [];
    const timestampMs = parseTimestampMs(record["timestamp"]);
    const parent = parentThreadId(payload);
    if (timestampMs === null || parent === undefined) return [];
    const cwd = nonEmptyString(payload["cwd"]);
    state.ready = true;
    state.active = true;
    state.anchorMs = timestampMs;
    state.parentId = parent;
    state.parent = {
      ...initialCodexScanState(),
      sessionId: parent,
      sawSessionMeta: true,
      ...(cwd === undefined ? {} : { cwd }),
    };
    return [];
  }
  if (!state.active || record["type"] === "session_meta") return [];

  if (record["type"] === "token_usage_record" || payload["type"] === "token_count") {
    const timestampMs = parseTimestampMs(record["timestamp"]);
    if (timestampMs !== null) {
      if (timestampMs - state.anchorMs >= FORK_COPY_MAX_GAP_MS) {
        state.active = false;
        return [];
      }
      state.anchorMs = timestampMs;
    }
  }
  return parseCodexLine(line, state.parent);
}

interface RecoveredForkRead {
  readonly size: number;
  readonly mtimeMs: number;
  readonly parentId: string;
  readonly records: readonly UsageRecord[];
  readonly total: number;
}

const recoveredForkCache = new Map<string, RecoveredForkRead>();
const recoveredForkReads = new Map<string, Promise<RecoveredForkRead | null>>();
const FORK_RECOVERY_CACHE_LIMIT = 128;
const SESSION_UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;

async function readForkParentRecords(
  path: string,
  expectedParentId: string,
): Promise<RecoveredForkRead | null> {
  const stats = await NodeFS.stat(path).catch(() => null);
  if (stats === null || !stats.isFile()) return null;
  const cached = recoveredForkCache.get(path);
  if (
    cached !== undefined &&
    cached.size === stats.size &&
    cached.mtimeMs === stats.mtimeMs &&
    cached.parentId === expectedParentId
  ) {
    return cached;
  }
  const inFlight = recoveredForkReads.get(path);
  if (inFlight !== undefined) return inFlight;
  const read = (async (): Promise<RecoveredForkRead | null> => {
    const parsed = await readTranscriptRecords(path, CODEX_FORK_RECOVERY_FORMAT);
    if (parsed === null) return null;
    const state = asObject(parsed.position.state);
    if (state?.["parentId"] !== expectedParentId) return null;
    const records = [...parsed.records, ...parsed.tailRecords];
    const result: RecoveredForkRead = {
      size: stats.size,
      mtimeMs: stats.mtimeMs,
      parentId: expectedParentId,
      records,
      total: records.reduce((sum, record) => sum + totalTokens(record.totals), 0),
    };
    if (recoveredForkCache.size >= FORK_RECOVERY_CACHE_LIMIT) recoveredForkCache.clear();
    recoveredForkCache.set(path, result);
    return result;
  })().finally(() => recoveredForkReads.delete(path));
  recoveredForkReads.set(path, read);
  return read;
}

/**
 * Finds Codex fork rollouts whose parent rollout is missing and rebuilds that parent's usage once
 * from the fork that copied the longest history. The returned map is keyed by the chosen fork's
 * path; its records keep the copied (re-stamped) timestamps Codex wrote and carry the parent's
 * session id and cwd.
 */
export async function recoverOrphanCodexForks(
  dirs: readonly ScannedDir[],
  cache: ScanCache,
): Promise<Map<string, readonly UsageRecord[]>> {
  const codexDirs = dirs.filter((dir) => dir.provider === "codex");
  if (codexDirs.length === 0) return new Map();

  const existingSessionIds = new Set<string>();
  const candidates = new Map<string, string>();
  const seenPaths = new Set<string>();
  for (const dir of codexDirs) {
    // Real Codex rollout names include the session UUID even when the file is outside this window.
    for (const name of dir.storeSessionNames ?? []) {
      for (const match of name.matchAll(SESSION_UUID)) existingSessionIds.add(match[0].toLowerCase());
    }
    for (const file of dir.files ?? []) {
      for (const record of file.records) {
        if (record.sessionId.length > 0) existingSessionIds.add(record.sessionId);
      }
      if (seenPaths.has(file.path)) continue;
      seenPaths.add(file.path);
      const cached = cache.get(file.path);
      const state = cached?.provider === "codex" ? cached.position.state : null;
      if (!isCodexScanState(state)) continue;
      if (state.sessionId.length > 0) existingSessionIds.add(state.sessionId);
      const parent = state.parentSessionId;
      if (state.sessionId.length > 0 && parent !== undefined && parent.length > 0) {
        candidates.set(file.path, parent);
      }
    }
  }

  const orphans = new Map<string, string[]>();
  for (const [path, parent] of candidates) {
    if (existingSessionIds.has(parent)) continue;
    const paths = orphans.get(parent) ?? [];
    paths.push(path);
    orphans.set(parent, paths);
  }

  const recovered = new Map<string, readonly UsageRecord[]>();
  await Promise.all(
    [...orphans].map(async ([parent, paths]) => {
      const reads = await Promise.all(
        paths.map(async (path) => ({ path, read: await readForkParentRecords(path, parent) })),
      );
      let best: { path: string; read: RecoveredForkRead } | null = null;
      for (const item of reads) {
        if (item.read === null) continue;
        if (best === null || item.read.total > best.read.total) best = { path: item.path, read: item.read };
      }
      if (best !== null && best.read.records.length > 0) {
        recovered.set(best.path, best.read.records);
      }
    }),
  );
  return recovered;
}

/**
 * `$CODEX_HOME` (else `~/.codex`) `sessions` and `archived_sessions`. T3 reads only `sessions` and
 * keeps archived rollouts through its scan cache; reading the archive gives a fresh cache the same
 * totals, and copies in both places dedupe as shared sessions.
 */
export function codexDirectories(environment: NodeJS.ProcessEnv, home: string): string[] {
  const configured = environment["CODEX_HOME"]?.trim();
  const codexHome = configured ? NodePath.normalize(configured) : NodePath.join(home, ".codex");
  return [NodePath.join(codexHome, "sessions"), NodePath.join(codexHome, "archived_sessions")];
}
