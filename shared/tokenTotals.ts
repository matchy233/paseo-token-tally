import type { TokenTotals } from "./contracts/usage.js";

export function totalTokens(totals: Readonly<TokenTotals>): number {
  // reasoningTokens is a subset of outputTokens and must not be added again.
  return (
    totals.uncachedInputTokens +
    totals.cachedInputTokens +
    totals.cacheCreationTokens +
    totals.outputTokens
  );
}
