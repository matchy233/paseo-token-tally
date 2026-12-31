// Ported from T3 Code (MIT, Copyright (c) 2026 T3 Tools Inc.): layout decisions of
// apps/web/src/components/usage/UsageLimitsPooled.tsx (PoolWindowCard, PoolBar, SegmentTriggers).
import type { RpcOutput } from "@getpaseo/plugin";
import type { AntigravityLoginLimits } from "../shared/contracts/antigravityLimits.js";
import type { ClaudeLoginLimits } from "../shared/claudeLimits.js";
import type { listResetCredits } from "../shared/resetCredits.js";
import type { QuotaProvider } from "../shared/contracts/quota.js";
import { GAP, space } from "./scale.js";
import { knownProvider } from "./aggregate.js";
import { withAntigravityLogins } from "./antigravityLogins.js";
import { withClaudeLogins } from "./claudeLogins.js";
import { limitAccounts } from "./limitAccounts.js";
import {
  collectLimitPools,
  type LimitDisplayMode,
  type LimitLogin,
  type LimitPoolMember,
  type LimitPoolReset,
  type LimitPoolWindow,
  paceDisplayPercent,
  parseTime,
  shownPercent,
} from "./limits.js";
import { formatAgo, formatResetsIn } from "./limitsCopy.js";
import { withResetCredits } from "./resetCredits.js";
import type { ProviderUsage } from "./usageReports.js";

/** Tailwind `@2xl` container width, where segments grow and show names. */
const ROOMY_POOL_WIDTH = 672;
const MIN_SEGMENT_WIDTH = 140;
const MIN_ROOMY_SEGMENT_WIDTH = 200;

/** What a segment and its popover show. */
export interface SegmentPayload {
  readonly member: LimitPoolMember;
  readonly reset: LimitPoolReset | undefined;
}

/** One account's place in a pool's bar, empty when the account has no such window. */
export interface PoolSlot {
  readonly key: string;
  readonly number: number;
  readonly payload: SegmentPayload | null;
}

/** The refill line under the headline: only pooled bars have one. */
export function nextRefill(pool: LimitPoolWindow, now: number): LimitPoolReset | undefined {
  return pool.columns.length > 1
    ? pool.resets.find((reset) => reset.at > now && reset.restoresPercent > 0)
    : undefined;
}

export function poolBarLayout(pool: LimitPoolWindow, width: number) {
  const count = pool.columns.length;
  const roomy = width >= ROOMY_POOL_WIDTH;
  const least = roomy ? MIN_ROOMY_SEGMENT_WIDTH : MIN_SEGMENT_WIDTH;
  const beside = count > 1 && (width === 0 || width >= count * least + (count - 1) * GAP.inline);
  const slots = pool.columns.map((column, index): PoolSlot => ({
    key: column.account.key,
    number: index + 1,
    payload: column.window && {
      member: column,
      reset: pool.resets.find(({ member }) => member === column),
    },
  }));
  const filled = slots.filter(({ payload }) => payload);
  return {
    roomy,
    height: space(roomy ? 8 : 5),
    // A single-account bar repeats the headline percentage.
    showAccountName: count > 1,
    columnsPerRow: beside ? count : 1,
    rows: beside ? [slots] : filled.map((slot) => [slot]),
    legend: roomy || width === 0 ? [] : filled,
  };
}

/** Banked reset credits, for the ticket on a segment's reset chip. */
export const creditCount = ({ account }: LimitPoolMember) =>
  account.resetCredits?.availableCount ?? 0;

export function segmentLabel(member: LimitPoolMember, now: number, mode: LimitDisplayMode): string {
  const { account, window } = member;
  const pace = paceDisplayPercent(window, now, mode);
  const credits = creditCount(member);
  const used = mode === "used";
  return [
    `${account.displayName}: ${shownPercent(window, mode)}% ${used ? "used" : "left"}`,
    formatResetsIn(window.resetsAt, now),
    pace !== null && `${pace}% of the window ${used ? "elapsed" : "left"}`,
    credits > 0 && `${credits} reset ${credits === 1 ? "credit" : "credits"} banked`,
  ]
    .filter(Boolean)
    .join(", ");
}

export type ResetCreditList = RpcOutput<typeof listResetCredits>;

/** Says why a card shows an earlier read, and how old it is unless the page says so. */
function staleNotice(
  { status, displayName, error, fetchedAt }: ProviderUsage,
  now: number,
  readAt: number | null,
) {
  if (status !== "available" || !error) return [];
  const failure = `${displayName}: ${error.replace(/\.$/, "")}`;
  return fetchedAt && readAt === null
    ? `${failure} — showing limits read ${formatAgo(now - Date.parse(fetchedAt))}`
    : failure;
}

const byName = (left: LimitLogin, right: LimitLogin) =>
  left.displayName.localeCompare(right.displayName);

/**
 * Pools and read problems of the providers the filter shows; providers it cannot name always show.
 * `credits` are the banked resets of this daemon's logins, placed on the accounts they belong to.
 * `logins` are the Claude limits this daemon read itself, for accounts `providers` does not report
 * or reports without limits. `machine` names the host that holds those logins.
 */
export function limitsModel(
  providers: readonly ProviderUsage[],
  visible: ReadonlySet<QuotaProvider>,
  now: number,
  credits: ResetCreditList = { accounts: [], errors: [] },
  logins: readonly ClaudeLoginLimits[] = [],
  antigravityLogins: readonly AntigravityLoginLimits[] = [],
  machine = "",
) {
  const shown = withAntigravityLogins(
    withClaudeLogins(providers, logins, machine, now),
    antigravityLogins,
  ).filter((usage) => {
    const provider = knownProvider(usage.providerId);
    return provider === null || visible.has(provider);
  });
  const { accounts, balances, problems } = limitAccounts(shown);
  const pools = collectLimitPools(withResetCredits(accounts, credits.accounts, shown), now);
  const reads = providers.flatMap(({ fetchedAt }) => parseTime(fetchedAt) ?? []);
  const readAt = reads.length > 0 ? Math.max(...reads) : null;
  // Windows kept from an earlier read hide the failure unless it is said here.
  const stale = shown.flatMap((usage) => staleNotice(usage, now, readAt));
  return {
    pools,
    balances: balances.sort(byName),
    problems: problems.sort(byName),
    notices: [...new Set([...credits.errors, ...stale])],
    /** When Paseo last read any of the reports. */
    readAt,
  };
}
