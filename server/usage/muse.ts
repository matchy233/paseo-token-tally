// Ported from T3 Code (MIT, Copyright (c) 2026 T3 Tools Inc.)
// Source: packages/provider-muse/src/server/usage.ts
import * as NodePath from "node:path";

import { asObject, isCount, nonEmptyString } from "../json.js";
import {
  inclusiveTotals,
  STATELESS,
  tokenCount,
  totalTokens,
  type LineRecords,
  type TranscriptFormat,
} from "./records.js";

const EVENT_KINDS = ["model_completed", "automated_review_completed"];
// Native automated review completions use session payload version 3.
const PAYLOAD_VERSIONS: readonly unknown[] = [1, 3];

/** The records of a model completion in a runtime session. */
function parse(entry: Record<string, unknown>): LineRecords {
  const stream = asObject(entry["stream"]);
  const payload = asObject(entry["payload"]);
  const event = asObject(payload?.["event"]);
  const usage = asObject(event?.["usage"]);
  const id = nonEmptyString(entry["id"]);
  const sessionId = nonEmptyString(stream?.["id"]);
  const model =
    nonEmptyString(event?.["model"]) ?? nonEmptyString(asObject(event?.["model"])?.["model_id"]);
  if (
    entry["schema_version"] !== 1 ||
    entry["record_type"] !== "event" ||
    entry["payload_type"] !== "runtime.session" ||
    !PAYLOAD_VERSIONS.includes(entry["payload_schema_version"]) ||
    stream?.["kind"] !== "session" ||
    !EVENT_KINDS.includes(String(event?.["kind"])) ||
    !isCount(entry["recorded_at"]) ||
    id === undefined ||
    sessionId === undefined ||
    model === undefined ||
    usage === null
  ) {
    return {};
  }

  const input = tokenCount(usage["input_tokens"]);
  const cacheRead =
    usage["cache_read_tokens"] ?? usage["cached_input_tokens"] ?? usage["cached_tokens"];
  const cached = Math.min(input, tokenCount(cacheRead));
  const created = Math.min(input - cached, tokenCount(usage["cache_write_tokens"]));
  const totals = inclusiveTotals(
    input,
    cached,
    created,
    usage["output_tokens"],
    usage["reasoning_tokens"],
  );
  if (totalTokens(totals) === 0) return {};
  // Runtime envelopes can be copied into another session. The source record
  // identifies the inference even when the enclosing envelope has a new ID.
  const inference = nonEmptyString(payload?.["source_run_record_id"]) ?? id;
  return {
    records: [
      {
        provider: "muse",
        timestampMs: Math.trunc(Number(entry["recorded_at"]) / 1_000),
        model,
        sessionId,
        totals,
        reportedCostUsd: null,
        speed: "standard",
        dedupeKey: JSON.stringify(["muse", inference]),
      },
    ],
  };
}

export const museUsageFormat: TranscriptFormat<null> = {
  ...STATELESS,
  provider: "muse",
  marker: /"(model|automated_review)_completed"/,
  fileName: "session.jsonl",
  parse,
};

/**
 * T3 asks the `muse` binary for its home. Paseo reads the default data directory the binary uses
 * (`<data>/muse`, with `$XDG_DATA_HOME` as `<data>` when set) instead of starting it.
 */
export function museDirectories(environment: NodeJS.ProcessEnv, home: string): string[] {
  const data = environment["XDG_DATA_HOME"]?.trim() || NodePath.join(home, ".local", "share");
  return [NodePath.resolve(data, "muse", "sessions")];
}
