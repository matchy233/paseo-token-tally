import type { AntigravityLoginLimits } from "../shared/contracts/antigravityLimits.js";
import { knownProvider } from "./aggregate.js";
import { reportEmail } from "./resetCredits.js";
import { loginReport, type ProviderUsage } from "./usageReports.js";

const isAntigravity = ({ providerId }: ProviderUsage) =>
  knownProvider(providerId) === "antigravity";

export function antigravityTarget(
  reports: readonly ProviderUsage[],
  reportId: string,
): string | null | undefined {
  const entries = reports.filter(isAntigravity);
  const selected = entries.find((entry) => entry.reportId === reportId);
  if (!selected) return undefined;
  const unnamed = entries.filter((entry) => !reportEmail(entry));
  return reportEmail(selected) ?? (unnamed.length === 1 ? null : undefined);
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

const readAt = ({ fetchedAt }: ProviderUsage) => Date.parse(fetchedAt ?? "");

/** A comparison with an unknown time is false, so the reading in place stays. */
const isNewer = (candidate: ProviderUsage, current: ProviderUsage) =>
  candidate.windows.length > 0 &&
  (current.windows.length === 0 || readAt(candidate) > readAt(current));

/** The newer of two readings, under the name and id of `base`. */
function mergeReading(base: ProviderUsage, incoming: ProviderUsage): ProviderUsage {
  const [reading, other] = isNewer(incoming, base) ? [incoming, base] : [base, incoming];
  const { providerId, displayName, accountName, reportId } = base;
  return {
    ...reading,
    providerId,
    displayName,
    accountName,
    reportId,
    planLabel: reading.planLabel || other.planLabel,
    balances: base.balances?.length ? base.balances : incoming.balances,
  };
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
  const own = new Map(
    logins.map((login) => [
      login.email.toLowerCase(),
      loginReport("antigravity", "Antigravity", login, login.error),
    ]),
  );
  const result = [...providers];
  const placeOf = new Map<string, number>();
  const bare: number[] = [];
  providers.forEach((usage, index) => {
    if (!isAntigravity(usage)) return;
    const email = reportEmail(usage);
    const login = email && own.get(email);
    if (!email) bare.push(index);
    if (!email || !login) return;
    own.delete(email);
    placeOf.set(email, index);
    result[index] = mergeReading(usage, login);
  });

  const main =
    logins.find(({ isDefault }) => isDefault) ??
    (logins.length === 1 && logins[0]!.isDefault !== false ? logins[0] : undefined);
  const [index] = bare;
  // Several bare reports can be different accounts, so none of them is taken for the default one.
  if (main && index !== undefined && bare.length === 1) {
    const email = main.email.toLowerCase();
    const usage = providers[index]!;
    const place = placeOf.get(email);
    if (place === undefined) {
      const login = own.get(email)!;
      own.delete(email);
      const displayName = `${usage.displayName} (${main.email})`;
      result[index] = mergeReading(
        { ...usage, displayName, accountName: login.accountName },
        login,
      );
    } else {
      result[place] = mergeReading(result[place]!, usage);
      result.splice(index, 1);
    }
  }
  return [...result, ...own.values()];
}
