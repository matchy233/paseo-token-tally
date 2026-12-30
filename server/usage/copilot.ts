// GitHub Copilot CLI writes one `events.jsonl` per session under `~/.copilot/session-state`.
// It records one `session.usage_record` per billed API call with token counts and cache writes.
import * as NodePath from "node:path";

import { absentOr, asObject, isString, nonEmptyString, shapeOf } from "../json.js";
import {
  inclusiveTotals,
  parseTimestampMs,
  totalTokens,
  type LineRecords,
  type TranscriptFormat,
} from "./records.js";

interface CopilotState {
  sessionId: string;
  cwd?: string;
}

function parse(entry: Record<string, unknown>, state: CopilotState): LineRecords {
  const data = asObject(entry["data"]);
  if (entry["type"] === "session.start") {
    state.sessionId = nonEmptyString(data?.["sessionId"]) ?? state.sessionId;
    state.cwd = nonEmptyString(asObject(data?.["context"])?.["cwd"]) ?? state.cwd;
  }
  const usage = asObject(data?.["usage"]);
  const model = nonEmptyString(usage?.["model"]);
  const timestampMs = parseTimestampMs(entry["timestamp"]);
  if (
    entry["type"] !== "session.usage_record" ||
    usage === null ||
    model === undefined ||
    timestampMs === null
  ) {
    return {};
  }

  // `inputTokens` is the total prompt, including cache reads and cache writes (its tokenDetails
  // break down as `input + cache_read + cache_write`). Output includes reasoning.
  const totals = inclusiveTotals(
    usage["inputTokens"],
    usage["cacheReadTokens"],
    usage["cacheWriteTokens"],
    usage["outputTokens"],
    usage["reasoningTokens"],
  );
  if (totalTokens(totals) === 0) return {};
  const accounting = asObject(usage["accounting"]);
  const id =
    nonEmptyString(accounting?.["usageId"]) ??
    nonEmptyString(entry["id"]) ??
    nonEmptyString(usage["serviceRequestId"]);
  return {
    records: [
      {
        provider: "copilot",
        timestampMs,
        model,
        sessionId: state.sessionId || (nonEmptyString(accounting?.["sourceSessionId"]) ?? ""),
        cwd: state.cwd,
        totals,
        // The CLI's `cost` is an internal credit factor, not USD; price from the rate table.
        reportedCostUsd: null,
        speed: "standard",
        dedupeKey: id === undefined ? null : `copilot:${id}`,
      },
    ],
  };
}

export const copilotUsageFormat: TranscriptFormat<CopilotState> = {
  provider: "copilot",
  marker: /"session\.(start|usage_record)"/,
  fileName: "events.jsonl",
  initial: () => ({ sessionId: "" }),
  isState: shapeOf<CopilotState>({ sessionId: isString, cwd: absentOr(isString) }),
  parse,
};

/** Where GitHub Copilot CLI stores its per-session event folders. */
export function copilotDirectory(environment: NodeJS.ProcessEnv, home: string): string {
  const configured = environment["COPILOT_HOME"]?.trim();
  return NodePath.resolve(configured || NodePath.join(home, ".copilot"), "session-state");
}
