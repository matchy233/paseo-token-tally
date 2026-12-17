// Ported from T3 Code (MIT, Copyright (c) 2026 T3 Tools Inc.): the rows of SegmentPopover in
// apps/web/src/components/usage/UsageLimitsPooled.tsx.
import {
  paceRemainingPercent,
  remainingPercent,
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
  showUsed = false,
): SegmentDetailModel {
  const { account, window } = member;
  const timeLeft = paceRemainingPercent(window, now);
  const resetsIn = formatResetsIn(window, now, "in");
  const resets = window.resetsAt
    ? [formatUpcoming(window.resetsAt, now), resetsIn].filter(Boolean).join(" · ")
    : null;
  const remaining = remainingPercent(window);
  return {
    // The email gets its own line, so the title is the provider alone.
    title: account.email ? account.providerLabel : account.displayName,
    email: account.email,
    account: [
      ...row("Plan", account.planLabel),
      ...row("Signed in", account.hosts?.join(", ")),
      ...row("Via", account.source),
    ],
    window: [
      {
        label: showUsed ? "Used" : "Left",
        value: `${showUsed ? 100 - remaining : remaining}%`,
      },
      ...row("Resets", resets),
      ...row(
        "Even pace",
        timeLeft === null
          ? null
          : showUsed
            ? `${100 - timeLeft}% used by now`
            : `${timeLeft}% left by now`,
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
  const source = choice.sourceId ?? choice.accountId;
  const key = `${choice.provider}:${choice.email ?? ""}${source ? `:${choice.sourceId ?? ""}:${choice.accountId ?? ""}` : ""}:${choice.key}`;
  return previous?.key === key ? previous : { key, requestId: newRequestId(random) };
}
