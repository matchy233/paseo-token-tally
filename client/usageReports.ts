import type {
  ProviderUsageReading,
  UsageDetailReading,
  UsageReport,
  UsageReportEntry,
  UsageWindowReading,
} from "./forkSdk.js";
import { formatAgo } from "./limitsCopy.js";
import { english, type Translate } from "./translations.js";

export type { UsageReportEntry };

/** What the limit cards read for one account. */
export interface ProviderUsage {
  readonly providerId: string;
  /** "Claude (me@example.com)": the source, then the account. */
  readonly displayName: string;
  readonly status: UsageReport["status"];
  readonly planLabel: string | null;
  readonly sourceLabel: string | null;
  readonly fetchedAt: string | null;
  readonly windows: readonly UsageWindowReading[];
  /** Figures a source reports as text, such as a prepaid balance. */
  readonly details?: readonly UsageDetailReading[];
  readonly error: string | null;
}

function problemText(
  problem: Extract<UsageReport, { status: "unavailable" }>["problem"],
  now: number,
  t: Translate,
): string {
  if (problem.kind === "no_quota") return problem.detail;
  const remedy = problem.refreshedBy
    ? t("limits.remedyRun", { command: problem.refreshedBy })
    : t("limits.remedySignIn");
  if (problem.kind === "rejected") {
    return t("limits.loginRejected", { status: problem.status, remedy });
  }
  return t("limits.loginExpired", {
    ago: formatAgo(Math.max(0, now - Date.parse(problem.expiresAt)), t),
    remedy,
  });
}

/** Why a report has no windows, in words; null for one that read fine. */
function errorText(report: UsageReport, now: number, t: Translate): string | null {
  if (report.status === "error") return report.error;
  if (report.status === "unavailable") return problemText(report.problem, now, t);
  return null;
}

/** The latest failure owns the error; only a successful read owns the figures and their date. */
export function reportToProviderUsage(
  entry: UsageReportEntry,
  now: number,
  t: Translate = english,
): ProviderUsage {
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
    error: errorText(entry.report, now, t),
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
