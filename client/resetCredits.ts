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

/** A Claude profile such as `claude-work` has its own driver id but is still Claude's credits' owner. */
function ownerOf(
  entry: AccountResetCredits,
  accounts: readonly LimitAccount[],
  reports: readonly ProviderUsage[],
): LimitAccount | undefined {
  const email = entry.email?.toLowerCase();
  const matches = (driver: string, owner?: string) =>
    knownProvider(driver) === entry.provider && (email === undefined || email === owner);
  // A second organization may have no windows yet and still own the listed credit.
  const possible = reports.filter((report) =>
    matches(report.providerId, accountEmail(report.accountName ?? report.displayName)),
  );
  if (possible.length > 1) return undefined;
  const candidates = accounts.filter((account) => matches(account.driver, account.email));
  return candidates.length === 1 ? candidates[0] : undefined;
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
      key: option.creditId ?? "next",
      provider: credits.provider,
      email: credits.email,
      creditId: option.creditId,
      summary: expires ? `${summary} · expires in ${expires}` : summary,
      confirmDescription: `${option.label}: ${option.description} This cannot be undone.`,
    };
  });
}

const OUTCOME_TEXT: Record<ResetCreditOutcome, string> = {
  reset: "Reset applied. Your windows have cleared.",
  nothingToReset: "Nothing to reset right now.",
  noCredit: "No reset credit left.",
  alreadyRedeemed: "That credit was already redeemed.",
};

export function outcomeText(outcome: ResetCreditOutcome): string {
  return OUTCOME_TEXT[outcome];
}

function failureReason(failure: unknown): unknown {
  if (typeof failure === "string") return failure;
  if (typeof failure === "object" && failure !== null && "message" in failure) {
    return failure.message;
  }
  return undefined;
}

/** The server's reason a reset credit could not be used, or a generic line when it gave none. */
export function resetCreditFailureText(failure: unknown): string {
  const reason = failureReason(failure);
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
  if (Number.isNaN(date.getTime())) return "";
  const today = new Date(now);
  const time = clockTime(date);
  const days = dayIndex(date) - dayIndex(today);
  if (days === 0) return time;
  if (days === 1) return `tomorrow at ${time}`;
  const year = date.getFullYear() === today.getFullYear() ? "" : `/${date.getFullYear()}`;
  return `${date.getMonth() + 1}/${date.getDate()}${year} ${time}`;
}

export interface Rect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

const POPOVER_GAP = 6;

/** T3's `side="top" sideOffset={6}`: centered above the segment, below it when the top has no room. */
export function popoverPlacement(
  anchor: Rect,
  size: { readonly width: number; readonly height: number },
  containerWidth: number,
): { left: number; top: number } {
  const centered = anchor.x + anchor.width / 2 - size.width / 2;
  const left = Math.max(0, Math.min(centered, containerWidth - size.width));
  const above = anchor.y - POPOVER_GAP - size.height;
  return { left, top: above >= 0 ? above : anchor.y + anchor.height + POPOVER_GAP };
}

const ID_ALPHABET = "abcdefghijklmnopqrstuvwxyz0123456789";

/** An idempotency key for one redemption attempt; React Native has no `crypto.randomUUID`. */
export function newRequestId(random: () => number): string {
  return Array.from(
    { length: 32 },
    () => ID_ALPHABET[Math.floor(random() * ID_ALPHABET.length)],
  ).join("");
}
