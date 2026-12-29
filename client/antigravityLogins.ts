import type { AntigravityLoginLimits } from "../shared/contracts/antigravityLimits.js";
import { knownProvider } from "./aggregate.js";
import { accountEmail } from "./resetCredits.js";
import type { ProviderUsage } from "./usageReports.js";

export function antigravityTarget(
  reports: readonly ProviderUsage[],
  reportId: string,
): string | null | undefined {
  const entries = reports.filter((usage) => knownProvider(usage.providerId) === "antigravity");
  const selected = entries.find((entry) => entry.reportId === reportId);
  if (!selected) return undefined;
  const emailOf = (entry: ProviderUsage) => accountEmail(entry.accountName ?? entry.displayName);
  return emailOf(selected) ?? (entries.filter((entry) => !emailOf(entry)).length === 1 ? null : undefined);
}

export function updateAntigravityLogins(
  previous: readonly AntigravityLoginLimits[],
  fresh: AntigravityLoginLimits[],
  email: string | null | undefined,
): AntigravityLoginLimits[] {
  if (email === undefined) return fresh;
  const retained = previous.filter((login) =>
    email === null ? !login.isDefault : login.email.toLowerCase() !== email,
  );
  const updated = new Map(retained.map((login) => [login.email.toLowerCase(), login]));
  for (const login of fresh) updated.set(login.email.toLowerCase(), login);
  return [...updated.values()];
}

function loginCard({ email, planLabel, fetchedAt, windows, error }: AntigravityLoginLimits) {
  return {
    providerId: "antigravity",
    displayName: `Antigravity (${email})`,
    accountName: email,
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

function mergeReading(base: ProviderUsage, incoming: ProviderUsage): ProviderUsage {
  const incomingWins = isNewerReading(incoming, base);
  const primary = incomingWins ? incoming : base;
  const fallback = incomingWins ? base : incoming;
  const planLabel = primary.planLabel || fallback.planLabel;
  const balances = base.balances?.length ? base.balances : incoming.balances;
  return {
    ...primary,
    providerId: base.providerId,
    displayName: base.displayName,
    accountName: base.accountName,
    reportId: base.reportId,
    ...(planLabel ? { planLabel } : {}),
    ...(balances?.length ? { balances } : {}),
  };
}

function defaultLoginEmail(logins: readonly AntigravityLoginLimits[]): string | undefined {
  const target =
    logins.find((login) => login.isDefault) ??
    (logins.length === 1 && logins[0]?.isDefault !== false ? logins[0] : undefined);
  return target?.email.toLowerCase();
}

function mergeBareAntigravity(
  result: ProviderUsage[],
  bareIndices: readonly number[],
  defaultEmail: string | undefined,
  own: Map<string, { login: AntigravityLoginLimits; card: ProviderUsage }>,
  matchedIndex: Map<string, number>,
): Set<number> {
  const dropped = new Set<number>();
  if (defaultEmail === undefined || bareIndices.length !== 1) return dropped;
  const index = bareIndices[0]!;
  const usage = result[index]!;
  const existingIndex = matchedIndex.get(defaultEmail);
  if (existingIndex !== undefined) {
    result[existingIndex] = mergeReading(result[existingIndex]!, usage);
    dropped.add(index);
    return dropped;
  }
  const defaultEntry = own.get(defaultEmail);
  if (!defaultEntry) return dropped;
  own.delete(defaultEmail);
  matchedIndex.set(defaultEmail, index);
  const { card } = defaultEntry;
  result[index] = mergeReading(
    {
      ...usage,
      displayName: `${usage.displayName} (${defaultEntry.login.email})`,
      accountName: card.accountName,
    },
    card,
  );
  return dropped;
}

/**
 * Paseo's reports plus the Antigravity logins this plugin read itself. Matches email-bearing
 * Antigravity entries by email, and merges bare `Antigravity` reports (no email in display name)
 * into the default `~/.gemini` login (or sole login) so the default account is never duplicated or
 * assigned to another account.
 */
export function withAntigravityLogins(
  providers: readonly ProviderUsage[],
  logins: readonly AntigravityLoginLimits[],
): ProviderUsage[] {
  if (logins.length === 0) return [...providers];
  const own = new Map(
    logins.map((login) => [login.email.toLowerCase(), { login, card: loginCard(login) }]),
  );

  const result: ProviderUsage[] = [];
  const matchedIndex = new Map<string, number>();
  const bareIndices: number[] = [];

  for (const usage of providers) {
    if (knownProvider(usage.providerId) !== "antigravity") {
      result.push(usage);
      continue;
    }
    const email = accountEmail(usage.accountName ?? usage.displayName);
    if (!email) {
      bareIndices.push(result.length);
      result.push(usage);
      continue;
    }
    const entry = own.get(email);
    if (!entry) {
      result.push(usage);
      continue;
    }
    own.delete(email);
    matchedIndex.set(email, result.length);
    result.push(mergeReading(usage, entry.card));
  }

  const dropped = mergeBareAntigravity(
    result,
    bareIndices,
    defaultLoginEmail(logins),
    own,
    matchedIndex,
  );

  return [
    ...result.filter((_, index) => !dropped.has(index)),
    ...[...own.values()].map((item) => item.card),
  ];
}
