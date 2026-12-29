import type { ActivityBucket, ActivityKind } from "../../shared/contracts/activity.js";
import type { UsageProvider, UsageResolution } from "../../shared/contracts/usage.js";
import { makeBucketLabeler, type Attribution } from "./aggregate.js";

/** One tool, MCP, skill, or subagent invocation (or error update) read from a transcript. */
export interface ActivityRecord extends ClassifiedActivity {
  readonly provider: UsageProvider;
  readonly timestampMs: number;
  readonly sessionId: string;
  readonly cwd?: string;
  readonly parentSessionId?: string;
  readonly calls: number;
  readonly errors: number;
  readonly durationMs?: number;
  readonly estInputTokens?: number;
  readonly estOutputTokens?: number;
  /** Copies of one tool invocation share this key; each key counts once. */
  readonly dedupeKey: string | null;
}

const MAX_ESTIMATE_DEPTH = 8;

function estimatePayloadChars(value: unknown, depth = 0): number {
  if (value == null || depth > MAX_ESTIMATE_DEPTH) return 0;
  if (typeof value === "string") {
    // Skip inline base64 data URLs (e.g. screenshots) so image bytes do not masquerade as text tokens.
    if (value.startsWith("data:image/") && value.includes(";base64,")) return 0;
    return value.length;
  }
  if (typeof value === "number" || typeof value === "boolean") return String(value).length;
  if (Array.isArray(value)) {
    let total = 0;
    for (const item of value) total += estimatePayloadChars(item, depth + 1);
    return total;
  }
  if (typeof value === "object") {
    const obj = value as Record<string, unknown>;
    if (obj["type"] === "image" || obj["type"] === "image_url" || obj["type"] === "base64") {
      return 0;
    }
    let total = 0;
    for (const [key, entry] of Object.entries(obj)) {
      if (key === "data" && obj["type"] === "base64") continue;
      total += key.length + 3 + estimatePayloadChars(entry, depth + 1);
    }
    return total;
  }
  return 0;
}

/** Rough context footprint estimate (~4 chars per token) for tool arguments or tool results. */
export function estimatePayloadTokens(value: unknown): number {
  const chars = estimatePayloadChars(value);
  return chars > 0 ? Math.ceil(chars / 4) : 0;
}

export interface ClassifiedActivity {
  readonly kind: ActivityKind;
  readonly namespace?: string;
  readonly name: string;
}

export type PendingToolRef = ClassifiedActivity;

const MAX_PENDING_TOOLS = 256;

/** Keeps a bounded map of recent tool-call IDs so a later error result matches its tool. */
export function rememberPendingTool(
  pending: Record<string, PendingToolRef>,
  id: string,
  ref: PendingToolRef,
): void {
  if (!id) return;
  pending[id] = ref;
  const keys = Object.keys(pending);
  if (keys.length > MAX_PENDING_TOOLS) {
    for (const key of keys.slice(0, keys.length - MAX_PENDING_TOOLS)) delete pending[key];
  }
}

export function isPendingToolMap(value: unknown): value is Record<string, PendingToolRef> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  for (const entry of Object.values(value)) {
    if (typeof entry !== "object" || entry === null || Array.isArray(entry)) return false;
    const ref = entry as Record<string, unknown>;
    if (
      ref["kind"] !== "tool" &&
      ref["kind"] !== "mcp" &&
      ref["kind"] !== "skill" &&
      ref["kind"] !== "subagent"
    ) {
      return false;
    }
    if (typeof ref["name"] !== "string" || ref["name"].length === 0) return false;
    if (ref["namespace"] !== undefined && typeof ref["namespace"] !== "string") return false;
  }
  return true;
}

const GENERIC_SKILL_PARENTS = new Set(["skills", "skill", ".claude", ".codex", ".gemini", "."]);

/** Extracts a skill name from a path ending in `SKILL.md` (e.g. `.../skills/run-workflow/SKILL.md`). */
export function skillNameFromPath(filePath: string): string | null {
  const normalized = filePath.trim().replaceAll("\\", "/");
  if (!/(?:^|\/)SKILL\.md$/i.test(normalized)) return null;
  const parts = normalized.split("/").filter(Boolean);
  if (parts.length < 2) return null;
  const parent = parts[parts.length - 2]?.trim();
  if (!parent || GENERIC_SKILL_PARENTS.has(parent.toLowerCase())) return null;
  return parent;
}

/** Extracts any `SKILL.md` paths referenced inside a string (e.g. shell commands or read paths). */
export function skillNamesInText(text: string): string[] {
  const matches = text.match(/[^\s"'`<>|;()]+[/\\]SKILL\.md/gi);
  if (!matches) return [];
  const names = new Set<string>();
  for (const match of matches) {
    const skill = skillNameFromPath(match);
    if (skill !== null) names.add(skill);
  }
  return [...names];
}

/** Splits `mcp__<server>__<tool>` or `mcp:<server>:<tool>` into server namespace and tool name. */
export function parseMcpToolName(rawName: string): { namespace: string; name: string } | null {
  if (rawName.startsWith("mcp__")) {
    const rest = rawName.slice(5);
    const sep = rest.indexOf("__");
    if (sep > 0 && sep + 2 < rest.length) {
      return { namespace: rest.slice(0, sep), name: rest.slice(sep + 2) };
    }
  }
  if (rawName.startsWith("mcp:")) {
    const rest = rawName.slice(4);
    const sep = rest.indexOf(":");
    if (sep > 0 && sep + 1 < rest.length) {
      return { namespace: rest.slice(0, sep), name: rest.slice(sep + 1) };
    }
  }
  return null;
}

const text = (value: unknown): string | null =>
  typeof value === "string" && value.trim().length > 0 ? value.trim() : null;

const FILE_READ_TOOLS = new Set(["Read", "read", "read_file", "view_file", "cat", "readFile"]);
const SHELL_TOOLS = new Set(["Bash", "bash", "shell", "exec_command", "run_command", "terminal"]);

function inputPathCandidate(input: Record<string, unknown> | null): string | null {
  if (input === null) return null;
  return (
    text(input["file_path"]) ??
    text(input["filePath"]) ??
    text(input["path"]) ??
    text(input["Path"]) ??
    text(input["AbsolutePath"])
  );
}

function inputCommandCandidate(input: Record<string, unknown> | null): string | null {
  if (input === null) return null;
  return text(input["command"]) ?? text(input["CommandLine"]) ?? text(input["cmd"]);
}

/**
 * Normalizes a provider's raw tool call into one or more activity items.
 * Returns more than one entry when a file read or shell command also loads a `SKILL.md`.
 */
export function classifyToolCall(
  rawName: string,
  input: Record<string, unknown> | null = null,
): ClassifiedActivity[] {
  const name = rawName.trim();
  if (name.length === 0) return [];

  // Dedicated Skill invocation tool (Claude Code `Skill`, OpenCode `skill`)
  if (name === "Skill" || name === "skill") {
    const skillName =
      text(input?.["skill"]) ??
      text(input?.["name"]) ??
      text(input?.["skill_name"]) ??
      "Skill";
    return [{ kind: "skill", name: skillName }];
  }

  // Antigravity explicit MCP wrapper tool
  if (name === "call_mcp_tool") {
    const server = text(input?.["ServerName"]) ?? text(input?.["server"]) ?? "mcp";
    const tool = text(input?.["ToolName"]) ?? text(input?.["tool"]) ?? name;
    return [{ kind: "mcp", namespace: server, name: tool }];
  }

  // Prefixed MCP tool names (Claude Code, Codex, OpenCode)
  const mcp = parseMcpToolName(name);
  if (mcp !== null) {
    return [{ kind: "mcp", namespace: mcp.namespace, name: mcp.name }];
  }

  // Subagent delegation tools across Claude, Codex, Antigravity, OpenCode
  if (
    name === "Agent" ||
    name === "Task" ||
    name === "task" ||
    name === "invoke_subagent" ||
    name === "spawn_agent"
  ) {
    const target =
      text(input?.["subagent_type"]) ??
      text(input?.["TypeName"]) ??
      text(input?.["agent_type"]) ??
      text(input?.["Role"]) ??
      text(input?.["name"]) ??
      name;
    return [{ kind: "subagent", name: target }];
  }

  const results: ClassifiedActivity[] = [{ kind: "tool", name }];

  // Detect implicit skill loads via reading SKILL.md
  if (FILE_READ_TOOLS.has(name)) {
    const filePath = inputPathCandidate(input);
    const skill = filePath ? skillNameFromPath(filePath) : null;
    if (skill !== null) results.push({ kind: "skill", name: skill });
  } else if (SHELL_TOOLS.has(name)) {
    const command = inputCommandCandidate(input);
    if (command !== null) {
      for (const skill of skillNamesInText(command)) {
        results.push({ kind: "skill", name: skill });
      }
    }
  }

  return results;
}

type ToolOrigin = Pick<
  ActivityRecord,
  "provider" | "timestampMs" | "sessionId" | "cwd" | "parentSessionId"
>;
type ToolState = { pendingTools?: Record<string, PendingToolRef> };

function toolKey(origin: ToolOrigin, id: string | null, index = 0): string | null {
  if (id === null) return null;
  const key = `${origin.provider}:tool:${id}`;
  return index === 0 ? key : `${key}:${index}`;
}

export function toolCallRecords(
  origin: ToolOrigin,
  state: ToolState,
  id: string | null,
  items: readonly ClassifiedActivity[],
  input: unknown,
): ActivityRecord[] {
  const first = items[0];
  if (!first) return [];
  if (id !== null) rememberPendingTool((state.pendingTools ??= {}), id, first);
  // Only the primary call owns the payload and its eventual result. A skill can share the call.
  const estInputTokens = estimatePayloadTokens(input);
  return items.map((item, index) => ({
    ...origin,
    ...item,
    calls: 1,
    errors: 0,
    ...(index === 0 && estInputTokens > 0 ? { estInputTokens } : {}),
    dedupeKey: toolKey(origin, id, index),
  }));
}

export function toolResultRecords(
  origin: ToolOrigin,
  state: ToolState,
  id: string | null,
  isError: boolean,
  output: unknown,
  fallbackName?: string | null,
): ActivityRecord[] {
  const pending = id === null ? undefined : state.pendingTools?.[id];
  if (id !== null && state.pendingTools) delete state.pendingTools[id];
  const ref = pending ?? (fallbackName ? classifyToolCall(fallbackName)[0] : undefined);
  if (!ref) return [];
  const estOutputTokens = estimatePayloadTokens(output);
  if (!isError && estOutputTokens === 0) return [];
  return [
    {
      ...origin,
      kind: ref.kind,
      ...(ref.namespace === undefined ? {} : { namespace: ref.namespace }),
      name: ref.name,
      calls: 0,
      errors: isError ? 1 : 0,
      ...(estOutputTokens > 0 ? { estOutputTokens } : {}),
      dedupeKey: toolKey(origin, id),
    },
  ];
}

export function mergeActivityCopies(held: ActivityRecord, copy: ActivityRecord): ActivityRecord {
  // Prefer a richer MCP classification over a generic top-level tool wrapper when both share a
  // call_id (e.g. Codex `function_call: js` paired with `item_completed: McpToolCall cua_repl/js`).
  const upgradeToMcp = held.kind === "tool" && copy.kind === "mcp";
  const kind = upgradeToMcp ? copy.kind : held.kind;
  const namespace = upgradeToMcp ? copy.namespace : held.namespace;
  const name = upgradeToMcp ? copy.name : held.name;
  const calls = Math.max(held.calls, copy.calls);
  const errors = Math.max(held.errors, copy.errors);
  const durationMs =
    held.durationMs === undefined && copy.durationMs === undefined
      ? undefined
      : Math.max(held.durationMs ?? 0, copy.durationMs ?? 0);
  const estInputTokens =
    held.estInputTokens === undefined && copy.estInputTokens === undefined
      ? undefined
      : Math.max(held.estInputTokens ?? 0, copy.estInputTokens ?? 0);
  const estOutputTokens =
    held.estOutputTokens === undefined && copy.estOutputTokens === undefined
      ? undefined
      : Math.max(held.estOutputTokens ?? 0, copy.estOutputTokens ?? 0);
  if (
    !upgradeToMcp &&
    calls === held.calls &&
    errors === held.errors &&
    durationMs === held.durationMs &&
    estInputTokens === held.estInputTokens &&
    estOutputTokens === held.estOutputTokens
  ) {
    return held;
  }
  const { namespace: _oldNamespace, ...rest } = held;
  return {
    ...rest,
    kind,
    ...(namespace === undefined ? {} : { namespace }),
    name,
    calls,
    errors,
    ...(durationMs === undefined ? {} : { durationMs }),
    ...(estInputTokens === undefined ? {} : { estInputTokens }),
    ...(estOutputTokens === undefined ? {} : { estOutputTokens }),
  };
}

/** Deduplicates newline-terminated activity records within one file by `dedupeKey`. */
export function dedupeActivityWithinFile(
  records: readonly ActivityRecord[],
): readonly ActivityRecord[] {
  const kept: ActivityRecord[] = [];
  const firstIndex = new Map<string, number>();
  for (const record of records) {
    if (record.dedupeKey !== null) {
      const index = firstIndex.get(record.dedupeKey);
      if (index !== undefined) {
        kept[index] = mergeActivityCopies(kept[index]!, record);
        continue;
      }
      firstIndex.set(record.dedupeKey, kept.length);
    }
    kept.push(record);
  }
  return kept;
}

export type ActivityAttributionLookup = (record: ActivityRecord) => Attribution;

export interface ActivityAggregateOptions {
  readonly timeZone: string;
  readonly resolution: UsageResolution;
  readonly sinceMs: number;
  readonly untilMs: number;
}

interface MutableActivityBucket {
  calls: number;
  errors: number;
  durationMs: number;
  durationCount: number;
  estInputTokens: number;
  estOutputTokens: number;
}

interface ActivityContribution {
  record: ActivityRecord;
  readonly inWindow: boolean;
}

const SEPARATOR = "\u0000";

export class ActivityAggregator {
  readonly #buckets = new Map<string, MutableActivityBucket>();
  readonly #seen = new Map<string, ActivityContribution>();
  readonly #label: (timestampMs: number) => string;
  readonly #options: ActivityAggregateOptions;
  readonly #attribution: ActivityAttributionLookup;
  readonly #onCounted: ((record: ActivityRecord) => void) | undefined;

  constructor(
    options: ActivityAggregateOptions,
    attribution: ActivityAttributionLookup = () => ({ project: null, agent: null }),
    onCounted?: (record: ActivityRecord) => void,
  ) {
    this.#options = options;
    this.#attribution = attribution;
    this.#onCounted = onCounted;
    this.#label = makeBucketLabeler(options.timeZone, options.resolution);
  }

  add(record: ActivityRecord): boolean {
    if (record.dedupeKey !== null) {
      const held = this.#seen.get(record.dedupeKey);
      if (held !== undefined) {
        if (held.inWindow) held.record = mergeActivityCopies(held.record, record);
        return false;
      }
    }
    const inWindow =
      record.timestampMs >= this.#options.sinceMs && record.timestampMs < this.#options.untilMs;
    if (record.dedupeKey !== null) {
      this.#seen.set(record.dedupeKey, { record, inWindow });
      return inWindow;
    }
    if (!inWindow) return false;
    this.#accumulate(record);
    return true;
  }

  #bucketFor(record: ActivityRecord): MutableActivityBucket {
    const { project, agent } = this.#attribution(record);
    const key = [
      this.#label(record.timestampMs),
      record.provider,
      project ?? "",
      agent ?? "",
      record.kind,
      record.namespace ?? "",
      record.name,
    ].join(SEPARATOR);
    let bucket = this.#buckets.get(key);
    if (bucket === undefined) {
      bucket = {
        calls: 0,
        errors: 0,
        durationMs: 0,
        durationCount: 0,
        estInputTokens: 0,
        estOutputTokens: 0,
      };
      this.#buckets.set(key, bucket);
    }
    return bucket;
  }

  #accumulate(record: ActivityRecord): void {
    this.#onCounted?.(record);
    const bucket = this.#bucketFor(record);
    bucket.calls += record.calls;
    bucket.errors += record.errors;
    if (record.durationMs !== undefined) {
      bucket.durationMs += record.durationMs;
      bucket.durationCount += Math.max(1, record.calls);
    }
    if (record.estInputTokens !== undefined) bucket.estInputTokens += record.estInputTokens;
    if (record.estOutputTokens !== undefined) bucket.estOutputTokens += record.estOutputTokens;
  }

  finish(): ActivityBucket[] {
    for (const { record, inWindow } of this.#seen.values()) {
      if (inWindow) this.#accumulate(record);
    }
    this.#seen.clear();
    return [...this.#buckets]
      .filter(([, bucket]) => bucket.calls > 0 || bucket.errors > 0)
      .map(([key, bucket]) => finishedActivityBucket(key, bucket))
      .sort(compareActivityBuckets);
  }
}

function finishedActivityBucket(key: string, bucket: MutableActivityBucket): ActivityBucket {
  const [label = "", provider = "", project = "", agent = "", kind = "tool", namespace = "", name = ""] =
    key.split(SEPARATOR);
  return {
    bucket: label,
    provider: provider as ActivityBucket["provider"],
    project: project || null,
    agent: agent || null,
    kind: kind as ActivityKind,
    namespace: namespace || null,
    name,
    calls: bucket.calls,
    errors: bucket.errors,
    ...(bucket.durationCount > 0
      ? { durationMs: Math.trunc(bucket.durationMs), durationCount: bucket.durationCount }
      : {}),
    ...(bucket.estInputTokens > 0 ? { estInputTokens: Math.trunc(bucket.estInputTokens) } : {}),
    ...(bucket.estOutputTokens > 0 ? { estOutputTokens: Math.trunc(bucket.estOutputTokens) } : {}),
  };
}

function compareActivityBuckets(a: ActivityBucket, b: ActivityBucket): number {
  return (
    a.bucket.localeCompare(b.bucket) ||
    a.provider.localeCompare(b.provider) ||
    a.kind.localeCompare(b.kind) ||
    (a.namespace ?? "").localeCompare(b.namespace ?? "") ||
    a.name.localeCompare(b.name) ||
    (a.project ?? "").localeCompare(b.project ?? "") ||
    (a.agent ?? "").localeCompare(b.agent ?? "")
  );
}
