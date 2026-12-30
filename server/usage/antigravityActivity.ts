// Antigravity's token usage comes from its conversation databases; the `transcript.jsonl` logs under
// `brain/` only tell which tools ran.
import * as NodeFS from "node:fs/promises";
import * as NodePath from "node:path";

import { isDirectory, realPath } from "../files.js";
import { paseoHome } from "../paseoHome.js";
import { classifyToolCall, estimatePayloadTokens, type ActivityRecord } from "./activity.js";
import { asObject, nonEmptyString } from "../json.js";
import { parseTimestampMs, STATELESS, type LineRecords, type TranscriptFormat } from "./records.js";
import { statTranscripts, type TranscriptListing } from "./transcripts.js";

function parse(entry: Record<string, unknown>, _state: null, filePath: string): LineRecords {
  const calls = entry["tool_calls"];
  const timestampMs = parseTimestampMs(entry["created_at"]);
  if (!Array.isArray(calls) || timestampMs === null) return {};
  // `.../brain/<conversation-id>/.system_generated/logs/transcript.jsonl`
  const folders = filePath.split(/[/\\]/);
  const brain = folders.lastIndexOf("brain");
  const sessionId = (brain < 0 ? undefined : folders[brain + 1]) ?? "";
  const step = entry["step_index"];
  const activities = calls.flatMap((value, callIndex) => {
    const call = asObject(value) ?? {};
    const items = classifyToolCall(nonEmptyString(call["name"]) ?? "", asObject(call["args"]));
    return items.map((item, index): ActivityRecord => {
      const payloadTokens = (payload: unknown) =>
        index === 0 ? estimatePayloadTokens(payload) || undefined : undefined;
      return {
        provider: "antigravity",
        timestampMs,
        sessionId,
        ...item,
        calls: 1,
        errors: 0,
        estInputTokens: payloadTokens(call["args"]),
        estOutputTokens: payloadTokens(call["result"] ?? call["output"]),
        dedupeKey:
          sessionId !== "" && Number.isFinite(step)
            ? `antigravity:tool:${sessionId}:${step}:${callIndex}:${index}`
            : null,
      };
    });
  });
  return { activities };
}

export const antigravityTranscriptFormat: TranscriptFormat<null> = {
  ...STATELESS,
  provider: "antigravity",
  marker: /"tool_calls"/,
  fileName: "transcript.jsonl",
  parse,
};

/** The `brain` directories of the given Antigravity data roots and of Zerosub's homes. */
export async function antigravityBrainDirs(
  roots: readonly string[],
  environment: NodeJS.ProcessEnv,
  home: string,
): Promise<string[]> {
  const homesDir = NodePath.join(paseoHome(environment, home), "zerosub", "homes");
  const homes = await NodeFS.readdir(homesDir, { withFileTypes: true }).catch(() => []);
  const zerosubRoots = homes
    .filter((entry) => entry.isDirectory() && entry.name.startsWith("antigravity"))
    .flatMap(({ name }) =>
      ["antigravity", "antigravity-cli", "antigravity-ide"].map((variant) =>
        NodePath.join(homesDir, name, ".gemini", variant),
      ),
    );
  const brains = await Promise.all(
    [...roots, ...zerosubRoots].map(async (root) => {
      const brain = NodePath.join(root, "brain");
      return (await isDirectory(brain)) ? [await realPath(brain)] : [];
    }),
  );
  return [...new Set(brains.flat())];
}

/** Lists each conversation's log by its fixed place, without walking `steps/` or `scratch/`. */
export async function listAntigravityActivityFiles(
  root: string,
  sinceMs: number,
  fileName = "transcript.jsonl",
): Promise<TranscriptListing> {
  let entries;
  try {
    entries = await NodeFS.readdir(root, { withFileTypes: true });
  } catch {
    return { files: [], walked: [], failedPaths: 1 };
  }
  const { files, failedPaths } = await statTranscripts(
    entries
      .filter((entry) => entry.isDirectory() || entry.isSymbolicLink())
      .map(({ name }) => NodePath.join(root, name, ".system_generated", "logs", fileName)),
  );
  return {
    files: files.filter((file) => file.mtimeMs >= sinceMs),
    walked: files.map((file) => file.path),
    failedPaths,
  };
}
