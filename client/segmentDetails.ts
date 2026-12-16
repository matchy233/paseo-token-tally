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
import { english, type Translate } from "./translations.js";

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
  t: Translate = english,
): SegmentDetailModel {
  const { account, window } = member;
  const timeLeft = paceRemainingPercent(window, now);
  const resetsIn = formatResetsIn(window, now, "in", t);
  const resets = window.resetsAt
    ? [formatUpcoming(window.resetsAt, now, t), resetsIn].filter(Boolean).join(" · ")
    : null;
  return {
    // The email gets its own line, so the title is the provider alone.
    title: account.email ? account.providerLabel : account.displayName,
    email: account.email,
    account: [...row(t("limits.plan"), account.planLabel), ...row(t("limits.via"), account.source)],
    window: [
      { label: t("limits.leftLabel"), value: `${remainingPercent(window)}%` },
      ...row(t("limits.resetsLabel"), resets),
      ...row(
        t("limits.evenPace"),
        timeLeft === null ? null : t("limits.evenPaceLeft", { percent: timeLeft }),
      ),
      ...row(
        t("limits.restores"),
        reset && reset.restoresPercent > 0
          ? t("limits.restoresPool", { percent: reset.restoresPercent })
          : null,
      ),
    ],
    choices: account.resetCredits ? resetCreditChoices(account.resetCredits, now, t) : [],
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
