import type { ActivityBucket, ActivityKind } from "../../shared/contracts/activity.js";
import {
  addTo,
  createAggregator,
  larger,
  nonZero,
  type AggregateWindow,
  type AttributionLookup,
} from "./aggregate.js";
import { absentOr, asObject, isString, nonEmptyString, shapeOf } from "../json.js";
import { type DatedRecord } from "./records.js";

/** Scan caches save a kind as its place in this list. */
export const ACTIVITY_KINDS = [
  "tool",
  "mcp",
  "skill",
  "subagent",
] as const satisfies readonly ActivityKind[];

export interface ClassifiedActivity {
  readonly kind: ActivityKind;
  readonly namespace?: string;
  readonly name: string;
}

/** The tools of recent calls by call id, so a later result finds its tool. */
export type PendingTools = Record<string, ClassifiedActivity>;

/** One tool, MCP, skill, or subagent invocation (or error update) read from a transcript. */
export interface ActivityRecord extends DatedRecord, ClassifiedActivity {
  readonly calls: number;
  readonly errors: number;
  readonly durationMs?: number;
  readonly estInputTokens?: number;
  readonly estOutputTokens?: number;
}

const MAX_ESTIMATE_DEPTH = 8;
const IMAGE_BLOCKS = new Set<unknown>(["image", "image_url", "base64"]);

function estimatePayloadChars(value: unknown, depth = 0): number {
  if (value == null || depth > MAX_ESTIMATE_DEPTH) return 0;
  if (typeof value === "string") {
    // Skip inline base64 data URLs (e.g. screenshots) so image bytes do not masquerade as text tokens.
    return value.startsWith("data:image/") && value.includes(";base64,") ? 0 : value.length;
  }
  if (typeof value !== "object") return String(value).length;
  if (Array.isArray(value)) {
    return value.reduce<number>((sum, item) => sum + estimatePayloadChars(item, depth + 1), 0);
  }
  if ("type" in value && IMAGE_BLOCKS.has(value.type)) return 0;
  return Object.entries(value).reduce(
    (sum, [key, entry]) => sum + key.length + 3 + estimatePayloadChars(entry, depth + 1),
    0,
  );
}

/** Rough context footprint estimate (~4 chars per token) for tool arguments or tool results. */
export const estimatePayloadTokens = (value: unknown): number =>
  Math.ceil(estimatePayloadChars(value) / 4);

const MAX_PENDING_TOOLS = 256;

const isPendingTool = shapeOf<ClassifiedActivity>({
  kind: (kind) => ACTIVITY_KINDS.some((known) => known === kind),
  namespace: absentOr(isString),
  name: (name) => nonEmptyString(name) !== undefined,
});

export function isPendingTools(value: unknown): value is PendingTools {
  const pending = asObject(value);
  return pending !== null && Object.values(pending).every((tool) => isPendingTool(tool));
}

const GENERIC_SKILL_PARENTS = new Set(["skills", "skill", ".claude", ".codex", ".gemini", "."]);

/** Extracts a skill name from a path ending in `SKILL.md` (e.g. `.../skills/run-workflow/SKILL.md`). */
export function skillNameFromPath(filePath: string): string | null {
  const parts = filePath.trim().split(/[/\\]+/);
  const parent = parts.at(-2)?.trim();
  if (parts.at(-1)?.toLowerCase() !== "skill.md" || !parent) return null;
  return GENERIC_SKILL_PARENTS.has(parent.toLowerCase()) ? null : parent;
}

/** Extracts any `SKILL.md` paths referenced inside a string (e.g. shell commands or read paths). */
export function skillNamesInText(text: string): string[] {
  // Without this check a long word costs the path search time quadratic in its length.
  if (!/SKILL\.md/i.test(text)) return [];
  const paths = text.match(/[^\s"'`<>|;()]+[/\\]SKILL\.md/gi) ?? [];
  return [...new Set(paths.map((path) => skillNameFromPath(path)).filter((name) => name !== null))];
}

/** Splits `mcp__<server>__<tool>` or `mcp:<server>:<tool>` into server namespace and tool name. */
export function parseMcpToolName(rawName: string): { namespace: string; name: string } | null {
  for (const [prefix, separator] of [
    ["mcp__", "__"],
    ["mcp:", ":"],
  ] as const) {
    if (!rawName.startsWith(prefix)) continue;
    const rest = rawName.slice(prefix.length);
    const at = rest.indexOf(separator);
    const name = rest.slice(at + separator.length);
    if (at > 0 && name !== "") return { namespace: rest.slice(0, at), name };
  }
  return null;
}

const SKILL_TOOLS = new Set(["Skill", "skill"]);
const SUBAGENT_TOOLS = new Set(["Agent", "Task", "task", "invoke_subagent", "spawn_agent"]);
const FILE_READ_TOOLS = new Set(["Read", "read", "read_file", "view_file", "cat", "readFile"]);
const SHELL_TOOLS = new Set(["Bash", "bash", "shell", "exec_command", "run_command", "terminal"]);

/**
 * Normalizes a provider's raw tool call into one or more activity items.
 * Returns more than one entry when a file read or shell command also loads a `SKILL.md`.
 */
export function classifyToolCall(
  rawName: string,
  input: Record<string, unknown> | null = null,
): ClassifiedActivity[] {
  const name = rawName.trim();
  const given = (...fields: string[]) =>
    fields
      .map((field) => input?.[field])
      .filter(isString)
      .map((value) => value.trim())
      .find((value) => value !== "");

  if (name === "") return [];
  if (SKILL_TOOLS.has(name)) {
    return [{ kind: "skill", name: given("skill", "name", "skill_name") ?? "Skill" }];
  }
  if (name === "call_mcp_tool") {
    const namespace = given("ServerName", "server") ?? "mcp";
    return [{ kind: "mcp", namespace, name: given("ToolName", "tool") ?? name }];
  }
  const mcp = parseMcpToolName(name);
  if (mcp !== null) return [{ kind: "mcp", ...mcp }];
  if (SUBAGENT_TOOLS.has(name)) {
    const target = given("subagent_type", "TypeName", "agent_type", "Role", "name");
    return [{ kind: "subagent", name: target ?? name }];
  }
  let skills: Array<string | null> = [];
  if (FILE_READ_TOOLS.has(name)) {
    const path = given("file_path", "filePath", "path", "Path", "AbsolutePath");
    skills = [skillNameFromPath(path ?? "")];
  } else if (SHELL_TOOLS.has(name)) {
    skills = skillNamesInText(given("command", "CommandLine", "cmd") ?? "");
  }
  return [
    { kind: "tool", name },
    ...skills.flatMap((skill) => (skill === null ? [] : { kind: "skill" as const, name: skill })),
  ];
}

/** A message's content blocks of the given types. */
export const blocksOf = (content: unknown, ...types: readonly unknown[]) =>
  (Array.isArray(content) ? content : []).flatMap((item) => {
    const block = asObject(item);
    return block !== null && types.includes(block["type"]) ? [block] : [];
  });

type ToolOrigin = Omit<DatedRecord, "dedupeKey">;
type ToolState = { pendingTools?: PendingTools };

const toolKey = (origin: ToolOrigin, id: string | null, index = 0) =>
  id === null ? null : `${origin.provider}:tool:${id}${index === 0 ? "" : `:${index}`}`;

/** Only the primary call owns the payload and its eventual result. A skill can share the call. */
export const toolRecords = (
  origin: ToolOrigin,
  id: string | null,
  items: readonly ClassifiedActivity[],
  measured: Partial<ActivityRecord>,
): ActivityRecord[] =>
  items.map((item, index) => ({
    ...origin,
    ...item,
    calls: 1,
    errors: 0,
    ...(index === 0 ? measured : undefined),
    dedupeKey: toolKey(origin, id, index),
  }));

export function toolCallRecords(
  origin: ToolOrigin,
  state: ToolState,
  id: string | null,
  items: readonly ClassifiedActivity[],
  input: unknown,
): ActivityRecord[] {
  const [first] = items;
  if (first && id) {
    const pending = (state.pendingTools ??= {});
    pending[id] = first;
    for (const key of Object.keys(pending).slice(0, -MAX_PENDING_TOOLS)) delete pending[key];
  }
  return toolRecords(origin, id, items, {
    estInputTokens: estimatePayloadTokens(input) || undefined,
  });
}

export function toolResultRecords(
  origin: ToolOrigin,
  state: ToolState,
  id: string | null,
  isError: boolean,
  output: unknown,
  fallbackName?: string,
): ActivityRecord[] {
  const pending = id === null ? undefined : state.pendingTools?.[id];
  if (id !== null) delete state.pendingTools?.[id];
  const ref = pending ?? classifyToolCall(fallbackName ?? "")[0];
  const estOutputTokens = estimatePayloadTokens(output) || undefined;
  if (!ref || (!isError && estOutputTokens === undefined)) return [];
  const errors = isError ? 1 : 0;
  return [{ ...origin, ...ref, calls: 0, errors, estOutputTokens, dedupeKey: toolKey(origin, id) }];
}

export function mergeActivityCopies(held: ActivityRecord, copy: ActivityRecord): ActivityRecord {
  // Prefer a richer MCP classification over a generic top-level tool wrapper when both share a
  // call_id (e.g. Codex `function_call: js` paired with `item_completed: McpToolCall cua_repl/js`).
  const { kind, namespace, name } = held.kind === "tool" && copy.kind === "mcp" ? copy : held;
  return {
    ...held,
    kind,
    namespace,
    name,
    calls: Math.max(held.calls, copy.calls),
    errors: Math.max(held.errors, copy.errors),
    durationMs: larger(held.durationMs, copy.durationMs),
    estInputTokens: larger(held.estInputTokens, copy.estInputTokens),
    estOutputTokens: larger(held.estOutputTokens, copy.estOutputTokens),
  };
}

export type ActivityAggregator = ReturnType<typeof createActivityAggregator>;

export const createActivityAggregator = (
  window: AggregateWindow,
  attribution?: AttributionLookup,
  onCounted?: (record: ActivityRecord) => void,
) =>
  createAggregator(
    window,
    {
      merge: mergeActivityCopies,
      identify: ({ kind, namespace, name }: ActivityRecord) => ({
        kind,
        namespace: namespace || null,
        name,
      }),
      empty: () => ({
        calls: 0,
        errors: 0,
        durationMs: 0,
        durationCount: 0,
        estInputTokens: 0,
        estOutputTokens: 0,
      }),
      count(sums, { calls, errors, durationMs, estInputTokens = 0, estOutputTokens = 0 }) {
        const durationCount = durationMs === undefined ? 0 : Math.max(1, calls);
        const amounts = { calls, errors, durationMs: durationMs ?? 0, durationCount };
        addTo(sums, { ...amounts, estInputTokens, estOutputTokens });
      },
      finished(group, { calls, errors, durationMs, durationCount, ...estimates }) {
        if (calls === 0 && errors === 0) return null;
        const duration = durationCount > 0 && { durationMs: Math.trunc(durationMs), durationCount };
        const bucket: ActivityBucket = {
          ...group,
          calls,
          errors,
          ...duration,
          ...nonZero(estimates),
        };
        return bucket;
      },
    },
    attribution,
    onCounted,
  );
