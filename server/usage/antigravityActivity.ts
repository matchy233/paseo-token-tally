import * as NodeFSSync from "node:fs";
import * as NodeFS from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";

import { paseoHome } from "../paseoHome.js";
import { classifyToolCall, estimatePayloadTokens, type ActivityRecord } from "./activity.js";
import { asObject, parseTimestampMs, type TranscriptFormat } from "./records.js";
import type { TranscriptFile } from "./transcripts.js";

const STAT_CONCURRENCY = 32;
const statFile = NodeUtil.promisify(NodeFSSync.stat);

/** Extracts `<conversation-id>` from `.../brain/<id>/.system_generated/logs/transcript.jsonl`. */
export function antigravitySessionFromPath(filePath: string | undefined): string {
  if (!filePath) return "";
  const parts = filePath.replaceAll("\\", "/").split("/");
  const brainIndex = parts.lastIndexOf("brain");
  if (brainIndex >= 0 && brainIndex + 1 < parts.length) {
    return parts[brainIndex + 1] ?? "";
  }
  return "";
}

export function parseAntigravityActivityLine(
  line: string,
  filePath?: string,
): readonly ActivityRecord[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch {
    return [];
  }
  const entry = asObject(parsed);
  if (entry === null || !Array.isArray(entry["tool_calls"])) return [];
  const timestampMs = parseTimestampMs(entry["created_at"]);
  if (timestampMs === null) return [];
  const sessionId = antigravitySessionFromPath(filePath);
  const stepIndex =
    typeof entry["step_index"] === "number" && Number.isFinite(entry["step_index"])
      ? entry["step_index"]
      : null;

  const activities: ActivityRecord[] = [];
  for (const [callIndex, rawCall] of entry["tool_calls"].entries()) {
    const call = asObject(rawCall);
    const rawName = typeof call?.["name"] === "string" ? call["name"] : "";
    if (!rawName) continue;
    const args = asObject(call?.["args"]);
    const items = classifyToolCall(rawName, args);
    const estInputTokens = estimatePayloadTokens(call?.["args"]);
    const estOutputTokens = estimatePayloadTokens(call?.["result"] ?? call?.["output"]);
    for (const [subIndex, item] of items.entries()) {
      activities.push({
        provider: "antigravity",
        timestampMs,
        sessionId,
        kind: item.kind,
        ...(item.namespace === undefined ? {} : { namespace: item.namespace }),
        name: item.name,
        calls: 1,
        errors: 0,
        ...(subIndex === 0 && estInputTokens > 0 ? { estInputTokens } : {}),
        ...(subIndex === 0 && estOutputTokens > 0 ? { estOutputTokens } : {}),
        dedupeKey:
          sessionId && stepIndex !== null
            ? `antigravity:tool:${sessionId}:${stepIndex}:${callIndex}:${subIndex}`
            : null,
      });
    }
  }
  return activities;
}

/**
 * Incremental activity-only scanner for Antigravity's `transcript.jsonl` logs under `brain/`.
 * Token usage continues to come from Antigravity's protobuf conversation databases.
 */
export const antigravityTranscriptFormat: TranscriptFormat<void> = {
  provider: "antigravity",
  // Usage comes from Antigravity's SQLite DBs; keep usageMarkers unmatched here.
  usageMarkers: ['"__antigravity_activity_only__"'],
  activityMarkers: ['"tool_calls"'],
  fileName: "transcript.jsonl",
  parseLine: () => [],
  parseActivityLine: (line, _state, filePath) => parseAntigravityActivityLine(line, filePath),
};

async function zerosubAntigravityBrains(
  environment: NodeJS.ProcessEnv,
  home: string,
): Promise<string[]> {
  const homesDir = NodePath.join(paseoHome(environment, home), "zerosub", "homes");
  const entries = await NodeFS.readdir(homesDir, { withFileTypes: true }).catch(() => []);
  const dirs: string[] = [];
  for (const entry of entries) {
    if (!entry.isDirectory() || !entry.name.startsWith("antigravity")) continue;
    for (const variant of ["antigravity", "antigravity-cli", "antigravity-ide"]) {
      const brain = NodePath.join(homesDir, entry.name, ".gemini", variant, "brain");
      const exists = await NodeFS.stat(brain).then(
        (stat) => stat.isDirectory(),
        () => false,
      );
      if (exists) dirs.push(brain);
    }
  }
  return dirs;
}

/** Finds Antigravity `brain` directories corresponding to the given Antigravity data roots. */
export async function antigravityBrainDirs(
  roots: readonly string[],
  environment: NodeJS.ProcessEnv,
  home: string,
): Promise<string[]> {
  const dirs = new Set<string>();
  for (const root of roots) {
    const resolved = await NodeFS.realpath(root).catch(() => root);
    const brain = NodePath.join(resolved, "brain");
    const exists = await NodeFS.stat(brain).then(
      (stat) => stat.isDirectory(),
      () => false,
    );
    if (exists) dirs.add(await NodeFS.realpath(brain).catch(() => brain));
  }
  for (const brain of await zerosubAntigravityBrains(environment, home)) {
    dirs.add(await NodeFS.realpath(brain).catch(() => brain));
  }
  return [...dirs];
}

const isIgnorableStatError = (error: unknown): boolean => {
  const code = error instanceof Error && "code" in error ? error.code : undefined;
  return code === "ENOENT" || code === "ENOTDIR";
};

/**
 * Lists `<brain>/<conversation-id>/.system_generated/logs/<fileName>` directly without recursing
 * into `steps/` or `scratch/` directories inside each conversation folder.
 */
export async function listAntigravityActivityFiles(
  root: string,
  sinceMs: number,
  fileName = "transcript.jsonl",
): Promise<{
  readonly files: readonly TranscriptFile[];
  readonly walked: readonly string[];
  readonly failedPaths: number;
}> {
  let entries;
  try {
    entries = await NodeFS.readdir(root, { withFileTypes: true });
  } catch {
    return { files: [], walked: [], failedPaths: 1 };
  }
  const candidates: string[] = [];
  for (const entry of entries) {
    if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;
    candidates.push(NodePath.join(root, entry.name, ".system_generated", "logs", fileName));
  }
  const files: Array<TranscriptFile | undefined> = Array.from({ length: candidates.length });
  const walked: Array<string | undefined> = Array.from({ length: candidates.length });
  let failedPaths = 0;
  const queue = candidates.entries();
  const worker = async (): Promise<void> => {
    for (const [index, path] of queue) {
      try {
        const stats = await statFile(path);
        if (!stats.isFile()) continue;
        walked[index] = path;
        if (stats.mtimeMs >= sinceMs) {
          files[index] = { path, size: stats.size, mtimeMs: stats.mtimeMs };
        }
      } catch (error) {
        if (!isIgnorableStatError(error)) failedPaths += 1;
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(STAT_CONCURRENCY, candidates.length) }, worker));
  return {
    files: files.filter((file): file is TranscriptFile => file !== undefined),
    walked: walked.filter((path): path is string => path !== undefined),
    failedPaths,
  };
}
