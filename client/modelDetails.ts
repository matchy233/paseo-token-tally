// Ported from T3 Code (MIT, Copyright (c) 2026 T3 Tools Inc.):
// apps/web/src/components/usage/usageBreakdown.ts and UsageModelDialog.tsx.
import type { UsageOverview } from "./aggregate.js";
import { formatCount, formatPercent, formatTokens, formatUsd } from "./format.js";

/** "1 session", "3 sessions" */
export const counted = (count: number, noun: string) =>
  `${formatCount(count)} ${noun}${count === 1 ? "" : "s"}`;

export const isAllUnpriced = ({ records, unpricedRecords }: UsageOverview) =>
  records > 0 && unpricedRecords === records;

/** The figures across the top of a dialog; one that cannot be known is left out. */
export function usageStats(
  usage: UsageOverview,
): readonly (readonly [label: string, value: string])[] {
  const { costUsd, totalTokens, uncachedInputTokens, cachedInputTokens, cacheCreationTokens } =
    usage;
  const unpriced = isAllUnpriced(usage);
  const pricedTokens =
    totalTokens - usage.models.reduce((sum, { unpricedTokens }) => sum + unpricedTokens, 0);
  const input = uncachedInputTokens + cachedInputTokens + cacheCreationTokens;
  return [
    ["Cost", unpriced ? "Unpriced" : formatUsd(costUsd)],
    ["Tokens", formatTokens(totalTokens)],
    ...(unpriced || pricedTokens <= 0
      ? []
      : [["Per 1M tokens", formatUsd((costUsd / pricedTokens) * 1_000_000)] as const]),
    ...(input === 0 ? [] : [["Cache hit", formatPercent(cachedInputTokens / input)] as const]),
  ];
}

/** Unknown savings read Unavailable, never $0.00; savings missing some cached tokens say so. */
export function cacheSavingsText({
  cacheSavingsUsd,
  cacheSavingsStatus,
}: Pick<UsageOverview, "cacheSavingsUsd" | "cacheSavingsStatus">): string {
  if (cacheSavingsStatus === "unavailable") return "Unavailable";
  return `${formatUsd(cacheSavingsUsd)}${cacheSavingsStatus === "partial" ? " (partial)" : ""}`;
}
