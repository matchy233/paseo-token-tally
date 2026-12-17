import type { AccountResetCredits } from "../shared/resetCredits.js";
import { knownProvider, PROVIDER_LABELS } from "./aggregate.js";
import type {
  ProviderUsageReading,
  UsageDetailReading,
  UsageReport,
  UsageReportEntry,
  UsageWindowReading,
} from "./forkSdk.js";
import type { LimitWindowKind } from "./limits.js";
import { formatAgo } from "./limitsCopy.js";

export type { UsageReportEntry };

/** A Paseo usage window with an optional explicit kind (external quota sources know their kind). */
export type ProviderUsageWindow = UsageWindowReading & { readonly kind?: LimitWindowKind };

/** What the limit cards read for one account. */
export interface ProviderUsage {
  readonly providerId: string;
  /** "Claude (me@example.com)": the source, then the account. */
  readonly displayName: string;
  readonly status: UsageReport["status"];
  readonly planLabel: string | null;
  readonly sourceLabel: string | null;
  readonly fetchedAt: string | null;
  readonly windows: readonly ProviderUsageWindow[];
  /** Figures a source reports as text, such as a prepaid balance. */
  readonly details?: readonly UsageDetailReading[];
  readonly error: string | null;
  /** The machine this reading came from, when the screen pools connected hosts. */
  readonly hostId?: string;
  readonly hostLabel?: string;
  /** Machines the same account was seen signed in on; filled by pooling. */
  readonly hostLabels?: readonly string[];
  /** Stable identity from the source (hub workspace, account id) when the display name lacks an email. */
  readonly accountIdentity?: string;
  /** Banked resets reported directly with an external account, e.g. through a hub. */
  readonly resetCredits?: AccountResetCredits;
  /** Read by Token Tally's own external provider RPC rather than Paseo's usage source bridge. */
  readonly external?: boolean;
}

function problemText(
  problem: Extract<UsageReport, { status: "unavailable" }>["problem"],
  now: number,
): string {
  if (problem.kind === "no_quota") return problem.detail;
  const remedy = problem.refreshedBy
    ? `Run ${problem.refreshedBy} to refresh it.`
    : "Sign in again.";
  if (problem.kind === "rejected") return `Login rejected (HTTP ${problem.status}). ${remedy}`;
  return `Login expired ${formatAgo(Math.max(0, now - Date.parse(problem.expiresAt)))}. ${remedy}`;
}

/** Why a report has no windows, in words; null for one that read fine. */
function errorText(report: UsageReport, now: number): string | null {
  if (report.status === "error") return report.error;
  if (report.status === "unavailable") return problemText(report.problem, now);
  return null;
}

/** The latest failure owns the error; only a successful read owns the figures and their date. */
export function reportToProviderUsage(entry: UsageReportEntry, now: number): ProviderUsage {
  const label = entry.account.label;
  const kept = entry.report.status === "available" ? undefined : entry.lastSuccessful;
  const { report, fetchedAt } = kept ?? entry;
  return {
    providerId: entry.sourceId,
    displayName: label ? `${entry.sourceLabel} (${label})` : entry.sourceLabel,
    status: report.status,
    planLabel: report.status === "available" ? (report.planLabel ?? null) : null,
    sourceLabel: entry.sourceLabel,
    fetchedAt,
    windows: report.status === "available" ? report.windows : [],
    details: report.status === "available" ? (report.details ?? []) : [],
    error: errorText(entry.report, now),
  };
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
    details: reading.details ?? [],
    error: reading.error ?? null,
  };
}

/** Hub accounts bridged through Paseo's registered usage sources carry this provider or label. */
export function isHubBridgeUsage(usage: ProviderUsage): boolean {
  return usage.providerId.startsWith("token-tally-") || Boolean(usage.sourceLabel?.startsWith("Token Tally "));
}

/** Maps Paseo's bridged hub source names back to provider names on remote hosts. */
export function normalizeSourceUsage(usage: ProviderUsage): ProviderUsage {
  const provider =
    knownProvider(usage.providerId) ??
    (usage.sourceLabel ? knownProvider(usage.sourceLabel) : null);
  if (provider === null || !isHubBridgeUsage(usage)) return usage;
  const sourceLabel = usage.sourceLabel ?? "";
  const oldLabel =
    sourceLabel ||
    (/^Token Tally\s+\S+/.exec(usage.displayName)?.[0] ?? "");
  const label = PROVIDER_LABELS[provider];
  return {
    ...usage,
    providerId: provider,
    sourceLabel: label,
    displayName:
      oldLabel && usage.displayName.startsWith(oldLabel)
        ? `${label}${usage.displayName.slice(oldLabel.length)}`
        : usage.displayName,
  };
}
