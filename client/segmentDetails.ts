// Ported from T3 Code (MIT, Copyright (c) 2026 T3 Tools Inc.): the rows of SegmentPopover in
// apps/web/src/components/usage/UsageLimitsPooled.tsx.
import {
  limitDisplayPercent,
  paceDisplayPercent,
  remainingPercent,
  type LimitDisplayMode,
  type LimitPoolMember,
  type LimitPoolReset,
} from "./limits.js";
import { formatResetsIn } from "./limitsCopy.js";
import {
  formatUpcoming,
  newRequestId,
  resetCreditChoices,
  type ResetCreditChoice,
} from "./resetCredits.js";

export interface DetailRow {
  readonly label: string;
  readonly value: string;
}

export interface SegmentDetailModel {
  readonly title: string;
  readonly email: string | undefined;
  /** Plan and source; empty when Paseo reports neither. */
  readonly account: readonly DetailRow[];
  readonly window: readonly DetailRow[];
  readonly choices: readonly ResetCreditChoice[];
}

const row = (label: string, value: string | null | undefined): DetailRow[] =>
  value ? [{ label, value }] : [];

export function segmentDetails(
  member: LimitPoolMember,
  reset: LimitPoolReset | undefined,
  now: number,
  displayMode: LimitDisplayMode = "remaining",
): SegmentDetailModel {
  const { account, window } = member;
  const pacePct = paceDisplayPercent(window, now, displayMode);
  const displayPct = limitDisplayPercent(remainingPercent(window), displayMode);
  const used = displayMode === "used";
  const resetsIn = formatResetsIn(window, now, "in");
  const resets = window.resetsAt
    ? [formatUpcoming(window.resetsAt, now), resetsIn].filter(Boolean).join(" · ")
    : null;
  return {
    // The email gets its own line, so the title is the provider alone.
    title: account.email ? account.providerLabel : account.displayName,
    email: account.email,
    account: [...row("Plan", account.planLabel), ...row("Via", account.source)],
    window: [
      { label: used ? "Used" : "Left", value: `${displayPct}%` },
      ...row("Resets", resets),
      ...row(
        "Even pace",
        pacePct === null ? null : `${pacePct}% ${used ? "used" : "left"} by now`,
      ),
      ...row(
        "Restores",
        reset && reset.restoresPercent > 0 ? `+${reset.restoresPercent}% of pool` : null,
      ),
    ],
    choices: account.resetCredits ? resetCreditChoices(account.resetCredits, now) : [],
  };
}

export interface RedeemAttempt {
  readonly key: string;
  readonly requestId: string;
}

/**
 * The attempt to send for `choice`: the unsettled one for the same credit keeps its idempotency
 * key, so retrying after a failure cannot spend a second credit.
 */
export function redeemAttempt(
  previous: RedeemAttempt | null,
  choice: ResetCreditChoice,
  random: () => number,
): RedeemAttempt {
  const key = `${choice.provider}:${choice.email ?? ""}:${choice.key}`;
  return previous?.key === key ? previous : { key, requestId: newRequestId(random) };
}
