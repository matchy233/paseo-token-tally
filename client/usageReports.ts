import type { PluginPaseoApi } from "@getpaseo/plugin/client";

/** One provider account as the official `providers.listUsage()` answers it. */
export type ProviderUsageReading = Awaited<
  ReturnType<PluginPaseoApi["providers"]["listUsage"]>
>["providers"][number];
export type UsageWindowReading = ProviderUsageReading["windows"][number];
export type UsageDetailReading = NonNullable<ProviderUsageReading["details"]>[number];
export type UsageBalanceReading = NonNullable<ProviderUsageReading["balances"]>[number];

/** What the limit cards read for one account. */
export interface ProviderUsage {
  readonly providerId: string;
  /** "Claude (me@example.com)": the source, then the account. */
  readonly displayName: string;
  readonly status: ProviderUsageReading["status"];
  readonly planLabel: string | null;
  readonly sourceLabel: string | null;
  readonly fetchedAt: string | null;
  readonly windows: readonly UsageWindowReading[];
  /** Structured metered balances (e.g. credits, extra usage) when reported by the host. */
  readonly balances?: readonly UsageBalanceReading[];
  /** Figures a source reports as text, such as a prepaid balance. */
  readonly details?: readonly UsageDetailReading[];
  readonly error: string | null;
}

/** One account from the official `providers.listUsage()`, which dates the whole list at once. */
export function readingToProviderUsage(
  reading: ProviderUsageReading,
  listFetchedAt: string,
): ProviderUsage {
  return {
    providerId: reading.providerId,
    displayName: reading.displayName,
    status: reading.status,
    planLabel: reading.planLabel,
    sourceLabel: reading.sourceLabel ?? null,
    fetchedAt: reading.fetchedAt ?? listFetchedAt,
    windows: reading.windows,
    balances: reading.balances ?? [],
    details: reading.details ?? [],
    error: reading.error ?? null,
  };
}
