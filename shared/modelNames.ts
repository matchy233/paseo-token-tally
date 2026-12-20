import type { UsageProvider } from "./usage.js";

// Effort, routing, billing and preview suffixes name the same underlying model. The
// Antigravity-only suffixes below are kept out of the common list so a real model name ending
// in `-n` or `-r` from another provider is not shortened.
const COMMON_SUFFIX =
  /-(?:extra-low|low|medium|high|xhigh|max|tiered|control|thinking|agent|trial|orchestrator|preview|customtools|free|fast)$/;
const ANTIGRAVITY_SUFFIX =
  /-(?:extra-low|low|medium|high|xhigh|max|tiered|control|thinking|agent|trial|orchestrator|preview|customtools|n|r)$/;

// MMDD snapshot dates (for example DeepSeek's -1017 or Qwen's -0902) sit before an optional
// variant suffix.
const SNAPSHOT_DATE = /-(?:(?:19|20)\d{6}|(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01]))(?=-|$)/g;

// `deepseek-v4-1-flash` -> `deepseek-v4.1-flash`, `glm-5-3` -> `glm-5.3`, `qwen3-8` -> `qwen3.8`.
// A hyphenated pair inside a longer token such as `agents-a1-4b` is not a version.
const VERSION_PAIR = /(?<![a-z0-9])([a-z]*)(\d+)-(\d+)(?=$|[^0-9a-z])/g;

/** Strips routing/reseller namespaces such as `mistral-vibe/` or `accounts/fireworks/models/`. */
function modelSegment(model: string): string {
  const slash = model.lastIndexOf("/");
  if (slash === -1) return model;
  const tail = model.slice(slash + 1);
  // Keep gateway labels like `openrouter/free` or `nous/welcome` instead of showing just `free`.
  return /[0-9._-]/.test(tail) ? tail : model;
}

/** Models used by one model across providers and resellers share one canonical name. */
export function canonicalModel(provider: UsageProvider, input: string): string {
  let model = input.trim().toLowerCase();
  if (model === "") return "";
  model = modelSegment(model);
  if (provider === "cursor") model = model.replace(/^cursor-/, "");
  if (model.startsWith("zai-glm-")) model = model.slice("zai-".length);
  if (model.startsWith("claude-")) {
    // Claude slugs use hyphenated versions already (`claude-opus-5-5`).
    model = model.replace(/(?<=\d)\.(?=\d)/g, "-");
  } else {
    model = model.replace(VERSION_PAIR, "$1$2.$3");
  }
  model = model.replace(SNAPSHOT_DATE, "");
  const suffix = provider === "antigravity" ? ANTIGRAVITY_SUFFIX : COMMON_SUFFIX;
  while (suffix.test(model)) model = model.replace(suffix, "");
  return model;
}

/** Canonical name for a model slug saved before canonical grouping existed. */
export function canonicalStoredModel(input: string): string {
  return canonicalModel("antigravity", input.trim().replace(/^cursor-/i, ""));
}
