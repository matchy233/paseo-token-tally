import type { AntigravityLoginLimits } from "../shared/contracts/antigravityLimits.js";
import { knownProvider } from "./aggregate.js";
import { accountEmail } from "./resetCredits.js";
import type { ProviderUsage } from "./usageReports.js";

function loginCard({ email, planLabel, fetchedAt, windows, error }: AntigravityLoginLimits) {
  return {
    providerId: "antigravity",
    displayName: `Antigravity (${email})`,
    sourceLabel: "Antigravity",
    status: windows.length === 0 && error ? "error" : "available",
    planLabel,
    fetchedAt,
    windows,
    error,
  } satisfies ProviderUsage;
}

function isNewerReading(candidate: ProviderUsage, existing: ProviderUsage): boolean {
  if (candidate.windows.length === 0) return false;
  if (existing.windows.length === 0) return true;
  const candidateMs = candidate.fetchedAt ? Date.parse(candidate.fetchedAt) : Number.NaN;
  const existingMs = existing.fetchedAt ? Date.parse(existing.fetchedAt) : Number.NaN;
  return Number.isFinite(candidateMs) && Number.isFinite(existingMs) && candidateMs > existingMs;
}

/**
 * Paseo's reports plus the Antigravity logins this plugin read itself. Matches email-bearing
 * Antigravity entries by email, and enriches a bare `Antigravity` report (no email in its display
 * name) with the default `~/.gemini` login (or sole remaining login) so the default account is not
 * duplicated.
 */
export function withAntigravityLogins(
  providers: readonly ProviderUsage[],
  logins: readonly AntigravityLoginLimits[],
): ProviderUsage[] {
  if (logins.length === 0) return [...providers];
  const own = new Map(
    logins.map((login) => [login.email.toLowerCase(), { login, card: loginCard(login) }]),
  );

  const firstPass = providers.map((usage) => {
    if (knownProvider(usage.providerId) !== "antigravity") return usage;
    const email = accountEmail(usage.displayName);
    if (!email) return usage;
    const entry = own.get(email);
    if (!entry) return usage;
    own.delete(email);
    if (isNewerReading(entry.card, usage)) {
      return {
        ...entry.card,
        providerId: usage.providerId,
        displayName: usage.displayName,
        ...(usage.balances?.length ? { balances: usage.balances } : {}),
      };
    }
    return entry.card.planLabel && !usage.planLabel
      ? { ...usage, planLabel: entry.card.planLabel }
      : usage;
  });

  const merged = firstPass.map((usage) => {
    if (knownProvider(usage.providerId) !== "antigravity") return usage;
    if (accountEmail(usage.displayName)) return usage;
    const defaultEntry =
      [...own.values()].find((item) => item.login.isDefault) ??
      (own.size === 1 ? [...own.values()][0] : undefined);
    if (!defaultEntry) return usage;
    own.delete(defaultEntry.login.email.toLowerCase());
    if (isNewerReading(defaultEntry.card, usage)) {
      return {
        ...defaultEntry.card,
        providerId: usage.providerId,
        displayName: defaultEntry.card.displayName,
        ...(usage.balances?.length ? { balances: usage.balances } : {}),
      };
    }
    return {
      ...usage,
      displayName: defaultEntry.card.displayName,
      planLabel: usage.planLabel ?? defaultEntry.card.planLabel,
    };
  });

  return [...merged, ...[...own.values()].map((item) => item.card)];
}
