import { z } from "zod";

/** A limit window under the id and label Paseo's Antigravity usage source gives it. */
export const AntigravityLimitWindow = z.object({
  id: z.string(),
  label: z.string(),
  usedPct: z.number().nullable(),
  resetsAt: z.string().nullable(),
  durationSeconds: z.number(),
});
export type AntigravityLimitWindow = z.infer<typeof AntigravityLimitWindow>;

/** The limits of one Antigravity account signed in on this daemon. */
export const AntigravityLoginLimits = z.object({
  email: z.string(),
  /** True when read from the default `~/.gemini` directory that Paseo's built-in source uses. */
  isDefault: z.boolean().optional(),
  planLabel: z.string().nullable(),
  /** The last good answer's windows, kept while later reads fail. */
  windows: z.array(AntigravityLimitWindow),
  fetchedAt: z.string().nullable(),
  /** Why the latest read failed. */
  error: z.string().nullable(),
});
export type AntigravityLoginLimits = z.infer<typeof AntigravityLoginLimits>;
