// Ported from T3 Code (MIT, Copyright (c) 2026 T3 Tools Inc.)
// Source: resolveModelAliases in apps/server/src/usage/usageAggregation.ts, and the
// `rateModel` of the Pi, Cursor and Antigravity drivers (usage.rateModel).
import type { UsageProvider } from "../../shared/contracts/usage.js";
import { antigravityRateModel } from "./antigravity.js";
import { cursorRateModel } from "./cursor.js";

/**
 * Resolves user model mappings to their final target, so `a -> b` and `b -> c` both land on `c`.
 * A model whose chain enters a loop is left unmapped.
 */
export function resolveModelAliases(
  aliases: Readonly<Record<string, string>>,
): ReadonlyMap<string, string> {
  const models = Object.keys(aliases);
  const memo = new Map<string, string | null>();
  for (const model of models) if (!memo.has(model)) walkAliases(aliases, model, memo);

  const resolved = new Map<string, string>();
  for (const model of models) {
    const target = memo.get(model);
    if (target !== null && target !== undefined) resolved.set(model, target);
  }
  return resolved;
}

// Memoizes every model on the path from `start`, so each alias is walked once.
function walkAliases(
  aliases: Readonly<Record<string, string>>,
  start: string,
  memo: Map<string, string | null>,
): void {
  const path: string[] = [];
  let target = start;
  while (Object.hasOwn(aliases, target) && !memo.has(target)) {
    path.push(target);
    // Null marks both the active walk and paths that end in a cycle.
    memo.set(target, null);
    target = aliases[target]!;
  }
  const terminal = Object.hasOwn(aliases, target) ? (memo.get(target) ?? null) : target;
  for (const alias of path) memo.set(alias, terminal);
}

const slicePiModel = (model: string) => model.slice(model.indexOf("/") + 1);
const RATE_MODELS: Partial<Record<UsageProvider, (model: string) => string>> = {
  pi: slicePiModel,
  omp: slicePiModel,
  cursor: cursorRateModel,
  antigravity: antigravityRateModel,
};

/** The rate-table name for a model ID of a provider that records usage under its own naming. */
export function providerRateModel(provider: UsageProvider, model: string): string | undefined {
  return RATE_MODELS[provider]?.(model);
}
