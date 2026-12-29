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

/** Plan-limit owners. Those not in `UsageProvider` have no transcripts, so no tokens or cost. */
export const QuotaProvider = z.enum([...UsageProvider.options, "mistral-vibe"]);
export type QuotaProvider = z.infer<typeof QuotaProvider>;
