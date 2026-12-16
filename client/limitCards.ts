// Ported from T3 Code (MIT, Copyright (c) 2026 T3 Tools Inc.): layout decisions of
// apps/web/src/components/usage/UsageLimitsPooled.tsx (PoolWindowCard, PoolBar, SegmentTriggers).
import type { RpcOutput } from "@getpaseo/plugin";
import type { ClaudeLoginLimits } from "../shared/claudeLimits.js";
import type { listResetCredits } from "../shared/resetCredits.js";
import type { UsageProvider } from "../shared/usage.js";
import { knownProvider } from "./aggregate.js";
import { withClaudeLogins } from "./claudeLogins.js";
import { limitAccounts, type ProviderUsage } from "./limitAccounts.js";
import {
  collectLimitPools,
  paceRemainingPercent,
  remainingPercent,
  type LimitPoolMember,
  type LimitPoolReset,
  type LimitPoolWindow,
} from "./limits.js";
import { formatAgo, formatResetsIn } from "./limitsCopy.js";
import { withResetCredits } from "./resetCredits.js";
import { english, type Translate } from "./translations.js";

/** Tailwind `@2xl` container width, where segments grow and show names. */
const ROOMY_POOL_WIDTH = 672;

/** The refill line under the headline: only pooled bars have one. */
export function nextRefill(pool: LimitPoolWindow, now: number): LimitPoolReset | null {
  if (pool.columns.length <= 1) return null;
  return pool.resets.find((reset) => reset.at > now && reset.restoresPercent > 0) ?? null;
}

export function poolBarLayout(pool: LimitPoolWindow, width: number) {
  const roomy = width >= ROOMY_POOL_WIDTH;
  const numbered = pool.columns.flatMap((column, position) =>
    column.window ? [{ member: column, index: position + 1 }] : [],
  );
  return {
    roomy,
    height: roomy ? 32 : 20,
    // A single-account bar repeats the headline percentage.
    showAccountName: pool.columns.length > 1,
    legend: roomy || width === 0 ? [] : numbered,
  };
}

/** Banked reset credits, for the ticket on a segment's reset chip. */
export const creditCount = (member: LimitPoolMember) =>
  member.account.resetCredits?.availableCount ?? 0;

export function segmentLabel(member: LimitPoolMember, now: number, t: Translate = english): string {
  const timeLeft = paceRemainingPercent(member.window, now);
  const credits = creditCount(member);
  return [
    t("limits.segmentPercentLeft", {
      name: member.account.displayName,
      percent: remainingPercent(member.window),
    }),
    formatResetsIn(member.window, now, "full", t),
    timeLeft === null ? null : t("limits.segmentWindowLeft", { percent: timeLeft }),
    credits ? t("limits.segmentCredits", { count: credits }) : null,
  ]
    .filter(Boolean)
    .join(t("common.listSeparator"));
}

/** T3's `md:grid-cols-[11rem_minmax(0,1fr)]`: figures beside the bar, stacked when compact. */
const STACKED = {
  flexDirection: "column",
  alignItems: "stretch",
  figuresWidth: undefined,
  barFlex: undefined,
} as const;
const SIDE_BY_SIDE = {
  flexDirection: "row",
  alignItems: "center",
  figuresWidth: 176,
  barFlex: 1,
} as const;

export function cardLayout(compact: boolean): typeof STACKED | typeof SIDE_BY_SIDE {
  return compact ? STACKED : SIDE_BY_SIDE;
}

export type ResetCreditList = RpcOutput<typeof listResetCredits>;

/** Says why a card shows an earlier read, and how old it is; null for a fresh card. */
function staleNotice(
  { status, displayName, error, fetchedAt }: ProviderUsage,
  now: number,
  t: Translate,
) {
  if (status !== "available" || !error) return null;
  const failure = t("limits.failure", { name: displayName, error: error.replace(/[.。]$/, "") });
  if (!fetchedAt) return failure;
  return t("limits.stale", {
    failure,
    ago: formatAgo(Math.max(0, now - Date.parse(fetchedAt)), t),
  });
}

/**
 * Pools and read problems of the providers the filter shows; providers it cannot name always show.
 * `credits` are the banked resets of this daemon's logins, placed on the accounts they belong to.
 * `logins` are the Claude limits this daemon read itself, for accounts `providers` does not report
 * or reports without limits.
 */
export function limitsModel(
  providers: readonly ProviderUsage[],
  visible: ReadonlySet<UsageProvider>,
  now: number,
  credits: ResetCreditList = { accounts: [], errors: [] },
  logins: readonly ClaudeLoginLimits[] = [],
  t: Translate = english,
) {
  const shown = withClaudeLogins(providers, logins).filter((usage) => {
    const provider = knownProvider(usage.providerId);
    return provider === null || visible.has(provider);
  });
  const read = limitAccounts(shown, t);
  const pools = collectLimitPools(withResetCredits(read.accounts, credits.accounts), now);
  const { balances, problems } = read;
  // Windows kept from an earlier read hide the failure unless it is said here.
  const notices = [...credits.errors, ...shown.flatMap((usage) => staleNotice(usage, now, t) ?? [])];
  return {
    pools,
    balances,
    problems,
    notices,
    empty:
      pools.length === 0 && balances.length === 0 && problems.length === 0 && notices.length === 0,
  };
}
