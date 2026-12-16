import type {
  ExternalUsageAccount,
  ExternalUsageSnapshot,
  ExternalWindowKind,
  HttpQuotaAccount,
} from "../shared/externalUsage.js";
import type { AccountResetCredits } from "../shared/resetCredits.js";
import type { ProviderUsage, ProviderUsageWindow } from "./usageReports.js";

export interface ExternalQuotaSource {
  readonly id: string;
  readonly label: string;
  readonly checkedAt: string;
  readonly error: string | null;
  readonly accounts: readonly HttpQuotaAccount[];
  readonly hostId?: string;
  readonly hostLabel?: string;
}

function resetCreditsOf(
  account: ExternalUsageAccount,
  sourceId: string,
): AccountResetCredits | undefined {
  if (account.provider !== "codex" || !account.resetCredits) return undefined;
  const { availableCount, nextCreditId, nextExpiresAt } = account.resetCredits;
  const email = account.email?.trim().toLowerCase() ?? null;
  const options =
    nextCreditId && availableCount > 0
      ? [
          {
            creditId: nextCreditId,
            label: "Codex rate limit reset",
            description: "Resets your current Codex rate-limit windows.",
            availableCount,
            ...(nextExpiresAt ? { expiresAt: nextExpiresAt } : {}),
          },
        ]
      : [];
  return {
    provider: "codex",
    email,
    availableCount,
    options,
    sourceId,
    accountId: account.id,
  };
}

function toProviderUsage(
  sourceId: string,
  sourceLabel: string,
  account: ExternalUsageAccount,
): ProviderUsage {
  const windows: ProviderUsageWindow[] = account.windows.map((window) => ({
    id: window.id,
    label: window.label,
    usedPct: window.usedPercent,
    remainingPct: 100 - window.usedPercent,
    resetsAt: window.resetsAt ?? null,
    ...(window.windowDurationMins === undefined
      ? {}
      : { durationSeconds: window.windowDurationMins * 60 }),
    kind: window.kind,
  }));
  const accountLabel = account.email?.trim() || account.id.replace(/\.json$/i, "");
  const resetCredits = resetCreditsOf(account, sourceId);
  return {
    providerId: account.provider,
    displayName: `${sourceLabel} (${accountLabel})`,
    status: account.status,
    planLabel: account.planLabel ?? null,
    sourceLabel,
    fetchedAt: account.checkedAt,
    windows,
    details: [],
    error: account.error ?? null,
    ...(account.accountIdentity ? { accountIdentity: account.accountIdentity } : {}),
    ...(resetCredits ? { resetCredits } : {}),
    external: true,
  };
}

/** Converts configured hubs and HTTP quota sources into the Limits view's account rows. */
export function externalUsageView(snapshot: ExternalUsageSnapshot): {
  readonly providers: ProviderUsage[];
  readonly quotas: ExternalQuotaSource[];
  readonly notices: string[];
} {
  const providers: ProviderUsage[] = [];
  const quotas: ExternalQuotaSource[] = [];
  const notices: string[] = [];
  for (const source of snapshot.sources) {
    if (source.error) notices.push(`${source.label}: ${source.error}`);
    if (source.unreadProviders && source.unreadProviders.length > 0) {
      notices.push(
        `${source.label}: unsupported hub providers: ${source.unreadProviders.join(", ")}`,
      );
    }
    for (const account of source.accounts) {
      providers.push(toProviderUsage(source.id, source.label, account));
    }
    if (source.kind === "http" && (source.quotaAccounts?.length ?? 0) > 0) {
      quotas.push({
        id: source.id,
        label: source.label,
        checkedAt: source.checkedAt,
        error: source.error ?? null,
        accounts: source.quotaAccounts ?? [],
      });
    }
  }
  return { providers, quotas, notices };
}

export type { ExternalWindowKind };
