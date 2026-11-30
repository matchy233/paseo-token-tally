import type {
  ProviderUsageReading,
  UsageDetailReading,
  UsageReport,
  UsageReportEntry,
  UsageWindowReading,
} from "./forkSdk.js";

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

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

function ago(elapsedMs: number): string {
  if (elapsedMs >= DAY) return `${Math.floor(elapsedMs / DAY)}d ago`;
  if (elapsedMs >= HOUR) return `${Math.floor(elapsedMs / HOUR)}h ago`;
  if (elapsedMs >= MINUTE) return `${Math.floor(elapsedMs / MINUTE)}m ago`;
  return "just now";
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
  return `Login expired ${ago(Math.max(0, now - Date.parse(problem.expiresAt)))}. ${remedy}`;
}

/** Why a report has no windows, in words; null for one that read fine. */
function errorText(report: UsageReport, now: number): string | null {
  if (report.status === "error") return report.error;
  if (report.status === "unavailable") return problemText(report.problem, now);
  return null;
}

export function reportToProviderUsage(entry: UsageReportEntry, now: number): ProviderUsage {
  const { report } = entry;
  const label = entry.account.label;
  return {
    providerId: entry.sourceId,
    displayName: label ? `${entry.sourceLabel} (${label})` : entry.sourceLabel,
    status: report.status,
    planLabel: report.status === "available" ? (report.planLabel ?? null) : null,
    sourceLabel: entry.sourceLabel,
    fetchedAt: entry.fetchedAt,
    windows: report.status === "available" ? report.windows : [],
    details: report.status === "available" ? (report.details ?? []) : [],
    error: errorText(report, now),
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
