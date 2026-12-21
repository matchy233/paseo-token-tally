import { z } from "zod";

/** Agent CLIs whose local transcripts the daemon scans. */
export const UsageProvider = z.enum([
  "codex",
  "claude",
  "grok",
  "cursor",
  "opencode",
  "antigravity",
  "pi",
  "muse",
  "copilot",
  "omp",
  "kilo",
]);
export type UsageProvider = z.infer<typeof UsageProvider>;
