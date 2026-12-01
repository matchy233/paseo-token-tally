// Ported from T3 Code (MIT, Copyright (c) 2026 T3 Tools Inc.):
// apps/web/src/components/usage/usageBreakdown.ts and UsageModelDialog.tsx.
import type { ModelTotals, TokenSplit } from "./aggregate.js";
import { formatPercent, formatTokens, formatUsd } from "./format.js";

export interface ModelStat {
  readonly label: string;
  readonly value: string;
}

function cacheHitRate(tokens: TokenSplit): number | null {
  const input = tokens.uncachedInputTokens + tokens.cachedInputTokens + tokens.cacheCreationTokens;
  return input === 0 ? null : tokens.cachedInputTokens / input;
}

/** Effective USD per million priced tokens, or `null` when none were priced. */
function costPerMillionTokens(model: ModelTotals): number | null {
  const pricedTokens = model.totalTokens - model.unpricedTokens;
  return pricedTokens <= 0 || model.unpriced ? null : (model.costUsd / pricedTokens) * 1_000_000;
}

/** The figures across the top of the model dialog; a figure that cannot be known is left out. */
export function modelStats(model: ModelTotals, tokens: TokenSplit): readonly ModelStat[] {
  const perMillion = costPerMillionTokens(model);
  const hitRate = cacheHitRate(tokens);
  return [
    { label: "Cost", value: model.unpriced ? "Unpriced" : formatUsd(model.costUsd) },
    { label: "Tokens", value: formatTokens(model.totalTokens) },
    perMillion === null ? null : { label: "Per 1M tokens", value: formatUsd(perMillion) },
    hitRate === null ? null : { label: "Cache hit", value: formatPercent(hitRate) },
  ].filter((stat) => stat !== null);
}
