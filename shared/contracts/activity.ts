import { z } from "zod";

const Count = z.number().int().nonnegative();

/** Normalized category for non-token agent activity extracted from local transcripts. */
export const ActivityKind = z.enum(["tool", "mcp", "skill", "subagent"]);
export type ActivityKind = z.infer<typeof ActivityKind>;

/**
 * Aggregated tool, MCP, skill, or subagent activity inside one time bucket.
 * Never stores raw arguments, prompts, or file contents.
 */
export const ActivityBucket = z.object({
  bucket: z.string().regex(/^\d{4}-\d{2}-\d{2}(T\d{2})?$/),
  provider: z.enum(["codex", "claude", "grok", "cursor", "opencode", "antigravity", "pi", "muse"]),
  project: z.string().nullable().optional(),
  agent: z.string().nullable().optional(),
  kind: ActivityKind,
  /** MCP server name for `mcp` entries; null or omitted for other kinds. */
  namespace: z.string().nullable().optional(),
  name: z.string().min(1),
  calls: Count,
  errors: Count,
  /** Sum of call durations in milliseconds when the provider logs execution timing. */
  durationMs: Count.optional(),
  /** Number of calls inside this bucket that carried timing metadata. */
  durationCount: Count.optional(),
  /** Estimated input tokens (~chars / 4) across tool arguments in this bucket. */
  estInputTokens: Count.optional(),
  /** Estimated output tokens (~chars / 4) across tool results returned to context in this bucket. */
  estOutputTokens: Count.optional(),
});
export type ActivityBucket = z.infer<typeof ActivityBucket>;
