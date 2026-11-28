// Ported from T3 Code (MIT, Copyright (c) 2026 T3 Tools Inc.)
// Source: packages/provider-muse/src/server/usage.ts
import * as NodePath from "node:path";

import {
  asObject,
  tokenCount,
  totalTokens,
  type TranscriptFormat,
  type UsageRecord,
} from "./records.js";

const EVENT_KINDS = new Set(["model_completed", "automated_review_completed"]);

const text = (value: unknown): string | null =>
  typeof value === "string" && value.length > 0 ? value : null;

/** The entry's event when it is a model completion of a runtime session; else null. */
function completedEvent(entry: Record<string, unknown>) {
  const stream = asObject(entry["stream"]);
  const payload = asObject(entry["payload"]);
  const event = asObject(payload?.["event"]);
  const payloadVersion = entry["payload_schema_version"];
  if (
    entry["schema_version"] !== 1 ||
    entry["record_type"] !== "event" ||
    entry["payload_type"] !== "runtime.session" ||
    // Native automated review completions use session payload version 3.
    (payloadVersion !== 1 && payloadVersion !== 3) ||
    stream?.["kind"] !== "session" ||
    event === null ||
    payload === null ||
    !EVENT_KINDS.has(String(event["kind"]))
  ) {
    return null;
  }
  const model = text(event["model"]) ?? text(asObject(event["model"])?.["model_id"]);
  const usage = asObject(event["usage"]);
  const sessionId = text(stream["id"]);
  return model === null || usage === null || sessionId === null
    ? null
    : { model, usage, sessionId, sourceRecordId: text(payload["source_run_record_id"]) };
}

function parseMuseRecord(parsed: unknown): readonly UsageRecord[] {
  const entry = asObject(parsed);
  const id = text(entry?.["id"]);
  const recordedAt = entry?.["recorded_at"];
  if (
    entry === null ||
    id === null ||
    !Number.isSafeInteger(recordedAt) ||
    (recordedAt as number) < 0
  )
    return [];
  const event = completedEvent(entry);
  if (event === null) return [];
  const { usage } = event;

  const input = tokenCount(usage["input_tokens"]);
  const cachedInputTokens = Math.min(
    input,
    tokenCount(
      usage["cache_read_tokens"] ?? usage["cached_input_tokens"] ?? usage["cached_tokens"],
    ),
  );
  const cacheCreationTokens = Math.min(
    input - cachedInputTokens,
    tokenCount(usage["cache_write_tokens"]),
  );
  const outputTokens = tokenCount(usage["output_tokens"]);
  const totals = {
    // Muse's cache counters are subsets of input; reasoning is a subset of output.
    uncachedInputTokens: input - cachedInputTokens - cacheCreationTokens,
    cachedInputTokens,
    cacheCreationTokens,
    outputTokens,
    reasoningTokens: Math.min(outputTokens, tokenCount(usage["reasoning_tokens"])),
  };
  if (totalTokens(totals) === 0) return [];
  return [
    {
      provider: "muse",
      timestampMs: Math.trunc((recordedAt as number) / 1_000),
      model: event.model,
      sessionId: event.sessionId,
      totals,
      reportedCostUsd: null,
      speed: "standard",
      // Runtime envelopes can be copied into another session. The source record
      // identifies the inference even when the enclosing envelope has a new ID.
      dedupeKey: JSON.stringify(["muse", event.sourceRecordId ?? id]),
    },
  ];
}

export const museUsageFormat: TranscriptFormat<void> = {
  provider: "muse",
  usageMarkers: ['"model_completed"', '"automated_review_completed"'],
  fileName: "session.jsonl",
  parseLine: (line) => {
    try {
      return parseMuseRecord(JSON.parse(line));
    } catch {
      return [];
    }
  },
};

/**
 * T3 asks the `muse` binary for its home. Paseo reads the default data directory the binary uses
 * (`<data>/muse`, with `$XDG_DATA_HOME` as `<data>` when set) instead of starting it.
 */
export function museDirectories(environment: NodeJS.ProcessEnv, home: string): string[] {
  const data = environment["XDG_DATA_HOME"]?.trim() || NodePath.join(home, ".local", "share");
  return [NodePath.resolve(data, "muse", "sessions")];
}
