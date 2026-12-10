import { z } from "zod";

/** A limit window under the id and label Paseo's Claude usage source gives it. */
export const ClaudeLimitWindow = z.object({
  id: z.string(),
  label: z.string(),
  usedPct: z.number().nullable(),
  resetsAt: z.string().nullable(),
  durationSeconds: z.number(),
});
export type ClaudeLimitWindow = z.infer<typeof ClaudeLimitWindow>;

/** A saved access token that ran out; running Claude Code with its directory renews it. */
export const ExpiredToken = z.object({
  expiresAt: z.string(),
  /** With `~` for the home directory; null for the default `~/.claude`. */
  configDir: z.string().nullable(),
  /** The daemon runs on Windows. */
  windows: z.boolean(),
});

/** The limits of one Claude account signed in on this daemon. */
export const ClaudeLoginLimits = z.object({
  email: z.string(),
  planLabel: z.string().nullable(),
  /** The last good answer's windows, kept while later reads fail. */
  windows: z.array(ClaudeLimitWindow),
  fetchedAt: z.string().nullable(),
  /** Why the latest read failed. */
  error: z.union([z.string(), ExpiredToken]).nullable(),
});
export type ClaudeLoginLimits = z.infer<typeof ClaudeLoginLimits>;
