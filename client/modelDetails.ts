// Ported from T3 Code (MIT, Copyright (c) 2026 T3 Tools Inc.):
// apps/web/src/components/usage/usageBreakdown.ts and UsageModelDialog.tsx.
import type { CacheSavingsStatus, ModelTotals, TokenSplit, UsageOverview } from "./aggregate.js";
import { formatPercent, formatTokens, formatUsd } from "./format.js";

export interface ModelStat {
  readonly label: string;
  readonly value: string;
}

export interface StatAmount {
  readonly costUsd: number;
  readonly totalTokens: number;
  readonly unpriced: boolean;
  readonly unpricedTokens: number;
}

function cacheHitRate(tokens: TokenSplit): number | null {
  const input = tokens.uncachedInputTokens + tokens.cachedInputTokens + tokens.cacheCreationTokens;
  return input === 0 ? null : tokens.cachedInputTokens / input;
}

/** Effective USD per million priced tokens, or `null` when none were priced. */
function costPerMillionTokens(amount: StatAmount): number | null {
  const pricedTokens = amount.totalTokens - amount.unpricedTokens;
  return pricedTokens <= 0 || amount.unpriced ? null : (amount.costUsd / pricedTokens) * 1_000_000;
}

export function isAllUnpriced(
  usage: Pick<UsageOverview, "records" | "unpricedRecords">,
): boolean {
  return usage.records > 0 && usage.unpricedRecords === usage.records;
}

/** The figures across the top of a detail dialog; a figure that cannot be known is left out. */
export function usageStats(amount: StatAmount, tokens: TokenSplit): readonly ModelStat[] {
  const perMillion = costPerMillionTokens(amount);
  const hitRate = cacheHitRate(tokens);
  return [
    { label: "Cost", value: amount.unpriced ? "Unpriced" : formatUsd(amount.costUsd) },
    { label: "Tokens", value: formatTokens(amount.totalTokens) },
    perMillion === null ? null : { label: "Per 1M tokens", value: formatUsd(perMillion) },
    hitRate === null ? null : { label: "Cache hit", value: formatPercent(hitRate) },
  ].filter((stat) => stat !== null);
}

export function modelStats(model: ModelTotals, tokens: TokenSplit): readonly ModelStat[] {
  return usageStats(model, tokens);
}

export function projectStats(usage: UsageOverview): readonly ModelStat[] {
  const unpricedTokens = usage.models.reduce((sum, entry) => sum + entry.unpricedTokens, 0);
  return usageStats(
    {
      costUsd: usage.costUsd,
      totalTokens: usage.totalTokens,
      unpriced: isAllUnpriced(usage),
      unpricedTokens,
    },
    usage,
  );
}

/** Unknown savings read Unavailable, never $0.00; savings missing some cached tokens say so. */
export function cacheSavingsText(usage: {
  readonly cacheSavingsUsd: number;
  readonly cacheSavingsStatus: CacheSavingsStatus;
}): string {
  if (usage.cacheSavingsStatus === "unavailable") return "Unavailable";
  const amount = formatUsd(usage.cacheSavingsUsd);
  return usage.cacheSavingsStatus === "partial" ? `${amount} (partial)` : amount;
}
