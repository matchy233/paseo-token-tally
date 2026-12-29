// Ported from T3 Code (MIT, Copyright (c) 2026 T3 Tools Inc.): layout decisions of
// apps/web/src/components/usage/UsageLimitsPooled.tsx (PoolWindowCard, PoolBar, SegmentTriggers).
import type { RpcOutput } from "@getpaseo/plugin";
import type { AntigravityLoginLimits } from "../shared/contracts/antigravityLimits.js";
import type { ClaudeLoginLimits } from "../shared/claudeLimits.js";
import type { listResetCredits } from "../shared/resetCredits.js";
import type { QuotaProvider } from "../shared/contracts/quota.js";
import { GAP } from "./scale.js";
import { knownProvider } from "./aggregate.js";
import { withAntigravityLogins } from "./antigravityLogins.js";
import { withClaudeLogins } from "./claudeLogins.js";
import { limitAccounts, type ProviderUsage } from "./limitAccounts.js";
import {
  collectLimitPools,
  limitDisplayPercent,
  paceDisplayPercent,
  remainingPercent,
  type LimitDisplayMode,
  type LimitPool,
  type LimitPoolColumn,
  type LimitPoolMember,
  type LimitPoolReset,
  type LimitPoolWindow,
} from "./limits.js";
import { formatAgo, formatResetsIn } from "./limitsCopy.js";
import { withResetCredits } from "./resetCredits.js";

/** Maps `provider\0email` to the 1-based profile position shown in its pooled limit card. */
export function buildAccountProfiles(pools: readonly LimitPool[]): ReadonlyMap<string, number> {
  const map = new Map<string, number>();
  for (const pool of pools) {
    const provider = knownProvider(pool.driver) ?? pool.driver;
    pool.accounts.forEach((account, index) => {
      const email = account.email?.toLowerCase();
      if (!email) return;
      const key = `${provider}\0${email}`;
      if (!map.has(key)) map.set(key, index + 1);
    });
  }
  return map;
}

/** Tailwind `@2xl` container width, where segments grow and show names. */
const ROOMY_POOL_WIDTH = 672;
const MIN_SEGMENT_WIDTH = 140;
const MIN_ROOMY_SEGMENT_WIDTH = 200;

export interface PoolBarSlot {
  readonly column: LimitPoolColumn;
  readonly position: number;
}

/** The refill line under the headline: only pooled bars have one. */
export function nextRefill(pool: LimitPoolWindow, now: number): LimitPoolReset | null {
  if (pool.columns.length <= 1) return null;
  return pool.resets.find((reset) => reset.at > now && reset.restoresPercent > 0) ?? null;
}

function poolBarRows(
  columns: readonly LimitPoolColumn[],
  columnsPerRow: number,
): (readonly PoolBarSlot[])[] {
  const slots: PoolBarSlot[] = columns.map((column, position) => ({ column, position }));
  if (columnsPerRow === 1) {
    return slots.filter((slot) => slot.column.window !== null).map((slot) => [slot]);
  }
  return slots.some((slot) => slot.column.window !== null) ? [slots] : [];
}

export function poolBarLayout(pool: LimitPoolWindow, width: number) {
  const roomy = width >= ROOMY_POOL_WIDTH;
  const minSegmentWidth = roomy ? MIN_ROOMY_SEGMENT_WIDTH : MIN_SEGMENT_WIDTH;
  const count = pool.columns.length;
  const fitsSingleRow =
    width === 0 || width >= count * minSegmentWidth + (count - 1) * GAP.inline;
  const columnsPerRow = count > 1 && fitsSingleRow ? count : 1;
  const numbered = pool.columns.flatMap((column, position) =>
    column.window ? [{ member: column, index: position + 1 }] : [],
  );
  return {
    roomy,
    height: roomy ? 32 : 20,
    // A single-account bar repeats the headline percentage.
    showAccountName: count > 1,
    columnsPerRow,
    rows: poolBarRows(pool.columns, columnsPerRow),
    legend: roomy || width === 0 ? [] : numbered,
  };
}

/** Banked reset credits, for the ticket on a segment's reset chip. */
export const creditCount = (member: LimitPoolMember) =>
  member.account.resetCredits?.availableCount ?? 0;

export function segmentLabel(
  member: LimitPoolMember,
  now: number,
  displayMode: LimitDisplayMode = "remaining",
): string {
  const pacePct = paceDisplayPercent(member.window, now, displayMode);
  const pct = limitDisplayPercent(remainingPercent(member.window), displayMode);
  const credits = creditCount(member);
  const used = displayMode === "used";
  return [
    `${member.account.displayName}: ${pct}% ${used ? "used" : "left"}`,
    formatResetsIn(member.window, now),
    pacePct === null
      ? null
      : `${pacePct}% of the window ${used ? "elapsed" : "left"}`,
    credits ? `${credits} reset ${credits === 1 ? "credit" : "credits"} banked` : null,
  ]
    .filter(Boolean)
    .join(", ");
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
function staleNotice({ status, displayName, error, fetchedAt }: ProviderUsage, now: number) {
  if (status !== "available" || !error) return null;
  const failure = `${displayName}: ${error.replace(/\.$/, "")}`;
  if (!fetchedAt) return failure;
  return `${failure} — showing limits read ${formatAgo(Math.max(0, now - Date.parse(fetchedAt)))}`;
}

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
  const read = limitAccounts(shown);
  const pools = collectLimitPools(withResetCredits(read.accounts, credits.accounts, shown), now);
  const { balances, problems } = read;
  // Windows kept from an earlier read hide the failure unless it is said here.
  const notices = [...credits.errors, ...shown.flatMap((usage) => staleNotice(usage, now) ?? [])];
  return {
    pools,
    balances,
    problems,
    notices,
    empty:
      pools.length === 0 && balances.length === 0 && problems.length === 0 && notices.length === 0,
  };
}
