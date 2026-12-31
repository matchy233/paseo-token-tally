// Ported from T3 Code (MIT, Copyright (c) 2026 T3 Tools Inc.): resetCreditChoices in
// packages/shared/src/usageLimitsCopy.ts, the outcome copy in apps/web/src/components/usage/UsageLimits.tsx
// and formatUpcomingTimestamp in apps/web/src/timestampFormat.ts.
import type {
  AccountResetCredits,
  ResetCreditOutcome,
  ResetCreditProvider,
} from "../shared/resetCredits.js";
import { knownProvider } from "./aggregate.js";
import type { LimitAccount } from "./limits.js";
import { formatDuration } from "./limitsCopy.js";
import type { UsageBackend } from "./usageBackend.js";
import type { ProviderUsage } from "./usageReports.js";

/**
 * The email in an account name, "me@example.com" or "Claude (me@example.com)"; it is how credits
 * and extra logins find their account.
 */
export function accountEmail(name: string): string | undefined {
  const trimmed = name.trim();
  const label = /\(([^()]*)\)$/.exec(trimmed)?.[1]?.trim() ?? (/\s/.test(trimmed) ? "" : trimmed);
  return label.includes("@") ? label.toLowerCase() : undefined;
}

export const reportEmail = ({
  accountName,
  displayName,
}: Pick<ProviderUsage, "accountName" | "displayName">) => accountEmail(accountName ?? displayName);

/** A Claude profile such as `claude-work` has its own driver id but is still Claude's credits' owner. */
function ownerOf(
  entry: AccountResetCredits,
  accounts: readonly LimitAccount[],
  reports: readonly ProviderUsage[],
): LimitAccount | undefined {
  const email = entry.email?.toLowerCase();
  const matches = (driver: string, owner: string | undefined) =>
    knownProvider(driver) === entry.provider && (email === undefined || email === owner);
  // A second organization may have no windows yet and still own the listed credit.
  if (reports.filter((report) => matches(report.providerId, reportEmail(report))).length > 1) {
    return undefined;
  }
  const owners = accounts.filter((account) => matches(account.driver, account.email));
  return owners.length === 1 ? owners[0] : undefined;
}

/** Each daemon login's credits on the Paseo account it belongs to. */
export function withResetCredits(
  accounts: readonly LimitAccount[],
  credits: readonly AccountResetCredits[],
  reports: readonly ProviderUsage[] = [],
): LimitAccount[] {
  const owned = new Map<string, AccountResetCredits>();
  for (const entry of credits) {
    const owner = ownerOf(entry, accounts, reports);
    if (owner) owned.set(owner.key, entry);
  }
  return accounts.map((account) => {
    const resetCredits = owned.get(account.key);
    return resetCredits ? { ...account, resetCredits } : account;
  });
}

export interface ResetCreditChoice {
  /**
   * The same for a retry. A credit's id changes when the daemon restarts, and Codex lists its next
   * credit only, under the title of that one.
   */
  readonly key: string;
  readonly provider: ResetCreditProvider;
  /** The account the credit belongs to, so redeeming spends from that account. */
  readonly email: string | null;
  readonly creditId: string | null;
  readonly summary: string;
  readonly confirmDescription: string;
}

export function resetCreditChoices(credits: AccountResetCredits, now: number): ResetCreditChoice[] {
  return credits.options.map((option) => {
    const expires = option.expiresAt ? formatDuration(Date.parse(option.expiresAt) - now) : null;
    const summary = `${option.label} · ${option.availableCount} left`;
    return {
      key: credits.provider === "codex" ? "next" : option.label,
      provider: credits.provider,
      email: credits.email,
      creditId: option.creditId,
      summary: expires ? `${summary} · expires in ${expires}` : summary,
      confirmDescription: `${option.label}: ${option.description} This cannot be undone.`,
    };
  });
}

/** React Native has no `crypto.randomUUID`. */
const newRequestId = () =>
  Array.from({ length: 32 }, () => Math.floor(Math.random() * 36).toString(36)).join("");

/**
 * The request id of each credit whose redemption has no answer yet. It outlives the page, because
 * a retry with another id could spend a second credit.
 */
const unanswered = new Map<string, string>();

export async function redeemCredit(
  { provider, email, creditId, key }: ResetCreditChoice,
  send: UsageBackend["redeemResetCredit"],
) {
  const credit = `${provider}:${email ?? ""}:${key}`;
  const requestId = unanswered.get(credit) ?? newRequestId();
  unanswered.set(credit, requestId);
  const answer = await send({ provider, email, creditId, requestId });
  unanswered.delete(credit);
  return answer;
}

export const OUTCOME_TEXT: Record<ResetCreditOutcome, string> = {
  reset: "Reset applied. Your windows have cleared.",
  nothingToReset: "Nothing to reset right now.",
  noCredit: "No reset credit left.",
  alreadyRedeemed: "That credit was already redeemed.",
};

/** The server's reason a reset credit could not be used, or a generic line when it gave none. */
export function resetCreditFailureText(failure: unknown): string {
  const reason =
    typeof failure === "object" && failure !== null && "message" in failure
      ? failure.message
      : failure;
  return typeof reason === "string" && reason.trim() !== ""
    ? reason
    : "Could not use the reset credit.";
}

function clockTime(date: Date): string {
  const hours = date.getHours();
  const minutes = String(date.getMinutes()).padStart(2, "0");
  return `${hours % 12 || 12}:${minutes} ${hours < 12 ? "AM" : "PM"}`;
}

const dayIndex = (date: Date) =>
  Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / 86_400_000;

/** "7:59 PM" today, "tomorrow at 7:59 PM", else "12/3 7:59 PM" (with the year when it differs). */
export function formatUpcoming(iso: string, now: number): string {
  const date = new Date(iso);
  const today = new Date(now);
  const time = clockTime(date);
  const days = dayIndex(date) - dayIndex(today);
  if (days === 0) return time;
  if (days === 1) return `tomorrow at ${time}`;
  const year = date.getFullYear() === today.getFullYear() ? "" : `/${date.getFullYear()}`;
  return `${date.getMonth() + 1}/${date.getDate()}${year} ${time}`;
}
