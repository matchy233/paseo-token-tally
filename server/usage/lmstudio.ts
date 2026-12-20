// LM Studio writes the full chat-completion response (including its usage block) to
// `~/.lmstudio/server-logs/<YYYY-MM>/*.log`. These are local models, so requests carry no API cost.
import * as NodeFS from "node:fs/promises";
import * as NodePath from "node:path";

import { asObject, tokenCount, totalTokens, type UsageRecord } from "./records.js";

const PREDICTION_MARKER =
  /\[(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}):(\d{2})\]\[INFO\]\[([^\]]+)\] Generated prediction: \{/g;

export interface LmStudioRead {
  readonly dir: string;
  readonly files: Array<{ readonly path: string; readonly records: UsageRecord[] }>;
  readonly missing: boolean;
  readonly error: boolean;
}

export function lmstudioDirectory(environment: NodeJS.ProcessEnv, home: string): string {
  const configured = environment["LMSTUDIO_HOME"]?.trim();
  if (!configured) return NodePath.join(home, ".lmstudio", "server-logs");
  const expanded =
    configured === "~" || configured.startsWith("~/") || configured.startsWith("~\\")
      ? NodePath.join(home, configured.slice(1))
      : configured;
  return NodePath.resolve(expanded, "server-logs");
}

function nonEmptyText(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
}

// The response is pretty-printed JSON; find its matching brace while respecting quoted strings.
function readJsonObject(logText: string, start: number): unknown | null {
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let index = start; index < logText.length; index += 1) {
    const char = logText[index];
    if (inString) {
      if (escaped) escaped = false;
      else if (char === "\\") escaped = true;
      else if (char === '"') inString = false;
      continue;
    }
    if (char === '"') inString = true;
    else if (char === "{") depth += 1;
    else if (char === "}") {
      depth -= 1;
      if (depth === 0) {
        try {
          return JSON.parse(logText.slice(start, index + 1));
        } catch {
          return null;
        }
      }
    }
  }
  return null;
}

function predictionTimestampMs(
  prediction: Record<string, unknown>,
  match: RegExpMatchArray,
): number | null {
  const created = prediction["created"];
  if (typeof created === "number" && Number.isFinite(created) && created > 0) {
    // Chat-completion `created` is Unix seconds; tolerate milliseconds if a future build changes it.
    return Math.trunc(created > 1_000_000_000_000 ? created : created * 1000);
  }
  const [year, month, day, hour, minute, second] = match.slice(1, 7).map(Number) as [
    number,
    number,
    number,
    number,
    number,
    number,
  ];
  const local = new Date(year, month - 1, day, hour, minute, second).getTime();
  return Number.isFinite(local) ? local : null;
}

/** Reads every `Generated prediction` response in one LM Studio server log. */
export function parseLmStudioLog(logText: string, sinceMs = 0): UsageRecord[] {
  const records: UsageRecord[] = [];
  for (const match of logText.matchAll(PREDICTION_MARKER)) {
    const start = (match.index ?? 0) + match[0].length - 1;
    const parsed = asObject(readJsonObject(logText, start));
    if (parsed === null) continue;

    const usage = asObject(parsed["usage"]);
    if (usage === null) continue;
    const outputTokens = tokenCount(usage["completion_tokens"]);
    const reasoningTokens = tokenCount(
      asObject(usage["completion_tokens_details"])?.["reasoning_tokens"],
    );
    const totals = {
      uncachedInputTokens: tokenCount(usage["prompt_tokens"]),
      cachedInputTokens: 0,
      cacheCreationTokens: 0,
      outputTokens,
      reasoningTokens: Math.min(outputTokens, reasoningTokens),
    };
    if (totalTokens(totals) === 0) continue;

    const timestampMs = predictionTimestampMs(parsed, match);
    if (timestampMs === null || timestampMs < sinceMs) continue;
    const model = nonEmptyText(parsed["model"]) ?? nonEmptyText(match[7]);
    if (model === null) continue;
    const id = nonEmptyText(parsed["id"]);
    records.push({
      provider: "lmstudio",
      timestampMs,
      model,
      sessionId: "",
      totals,
      reportedCostUsd: 0,
      speed: "standard",
      dedupeKey: id === null ? null : `lmstudio:${id}`,
    });
  }
  return records;
}

async function listLogFiles(dir: string): Promise<string[]> {
  const found: string[] = [];
  const entries = await NodeFS.readdir(dir, { withFileTypes: true });
  for (const entry of entries) {
    const path = NodePath.join(dir, entry.name);
    if (entry.isDirectory()) found.push(...(await listLogFiles(path)));
    else if (entry.isFile() && entry.name.endsWith(".log")) found.push(path);
  }
  return found.sort();
}

export async function readLmStudioUsage(
  environment: NodeJS.ProcessEnv,
  home: string,
  sinceMs: number,
): Promise<LmStudioRead> {
  const dir = lmstudioDirectory(environment, home);
  const stat = await NodeFS.stat(dir).catch(() => null);
  if (stat === null || !stat.isDirectory()) {
    return { dir, files: [], missing: true, error: false };
  }
  try {
    const files: Array<{ path: string; records: UsageRecord[] }> = [];
    let error = false;
    for (const path of await listLogFiles(dir)) {
      const info = await NodeFS.stat(path).catch(() => null);
      if (info === null) {
        error = true;
        continue;
      }
      if (info.mtimeMs < sinceMs) continue;
      let logText: string;
      try {
        logText = await NodeFS.readFile(path, "utf8");
      } catch {
        error = true;
        continue;
      }
      const records = parseLmStudioLog(logText, sinceMs);
      if (records.length > 0) files.push({ path, records });
    }
    return { dir, files, missing: false, error };
  } catch {
    return { dir, files: [], missing: false, error: true };
  }
}
