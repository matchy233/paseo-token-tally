import type { PluginPaseoApi } from "@getpaseo/plugin/client";
import { usageAccount } from "../shared/contracts/quotaSnapshots.js";
import { formatAgo, formatDuration } from "./limitsCopy.js";

/** One account's report from the official `usage.list()`. */
export type UsageReportEntry = Awaited<
  ReturnType<PluginPaseoApi["usage"]["list"]>
>["reports"][number];
type UsageReport = UsageReportEntry["report"];
type AvailableReport = Extract<UsageReport, { status: "available" }>;
type UsageProblem = Extract<UsageReport, { status: "unavailable" }>["problem"];
export type UsageWindowReading = AvailableReport["windows"][number];
export type UsageDetailReading = NonNullable<AvailableReport["details"]>[number];
export type UsageBalanceReading = NonNullable<AvailableReport["balances"]>[number];

/** What the limit cards read for one account. */
export interface ProviderUsage {
  readonly providerId: string;
  /** "Claude (me@example.com)": the source or its provider aliases, then the account. */
  readonly displayName: string;
  readonly status: UsageReport["status"];
  readonly planLabel: string | null;
  readonly sourceLabel: string | null;
  /** When the figures were read; null when the host cannot say. */
  readonly fetchedAt: string | null;
  readonly windows: readonly UsageWindowReading[];
  /** Structured metered balances (e.g. credits, extra usage) when reported by the host. */
  readonly balances?: readonly UsageBalanceReading[];
  /** Figures a source reports as text, such as a prepaid balance. */
  readonly details?: readonly UsageDetailReading[];
  readonly error: string | null;
  /** The `usage.list` id a refresh names. Absent on logins this plugin read itself. */
  readonly reportId?: string;
  /** What history and credits key this account on; `displayName` may carry provider aliases. */
  readonly accountName?: string;
  /** Tells an unlabeled account from its source's others when their names match. */
  readonly accountTag?: string;
  /** When the host last tried, which orders two copies of one report. */
  readonly attemptedAt?: string;
  readonly observedAt?: string | null;
  /** The figures are from an earlier successful read and are never recorded. */
  readonly stale?: boolean;
}

/** What this plugin read of a login itself, as a report of Paseo's. */
export const loginReport = (
  providerId: string,
  sourceLabel: string,
  login: Pick<ProviderUsage, "planLabel" | "fetchedAt" | "windows"> & { readonly email: string },
  error: string | null,
): ProviderUsage => ({
  providerId,
  displayName: `${sourceLabel} (${login.email})`,
  accountName: login.email,
  sourceLabel,
  status: login.windows.length === 0 && error ? "error" : "available",
  planLabel: login.planLabel,
  fetchedAt: login.fetchedAt,
  windows: login.windows,
  error,
});

function retryText(retryAt: string | undefined, now: number): string {
  const wait = retryAt ? Date.parse(retryAt) - now : Number.NaN;
  return wait > 0 ? ` Retrying in ${formatDuration(wait)}.` : "";
}

const sentence = (text: string) => (/[.!?]$/.test(text) ? text : `${text}.`);

function problemText(problem: UsageProblem, now: number): string {
  if (problem.kind === "no_quota") return problem.detail;
  const remedy = problem.refreshedBy
    ? `Run ${problem.refreshedBy} to refresh it.`
    : "Sign in again.";
  if (problem.kind === "rejected") return `Sign-in rejected (HTTP ${problem.status}). ${remedy}`;
  return `Sign-in expired ${formatAgo(now - Date.parse(problem.expiresAt))}. ${remedy}`;
}

function failureText(report: UsageReport, sourceLabel: string, now: number): string | null {
  switch (report.status) {
    case "available":
      return null;
    case "not_fetched":
      return `Not checked yet. ${sourceLabel} usage updates only when you refresh it.`;
    case "unavailable":
      return problemText(report.problem, now);
    case "error":
      return report.retryAt
        ? `${sentence(report.error)}${retryText(report.retryAt, now)}`
        : report.error;
  }
}

/** Every login of an account that failed is named, so the user knows which one to fix. */
function entryFailure(entry: UsageReportEntry, now: number): string | null {
  if (entry.loginErrors?.length) {
    return entry.loginErrors
      .map((login) => `${login.harness}: ${failureText(login.report, entry.sourceLabel, now)}`)
      .join("\n");
  }
  return failureText(entry.report, entry.sourceLabel, now);
}

function figures(report: AvailableReport) {
  return {
    status: "available" as const,
    planLabel: report.planLabel ?? null,
    observedAt: report.observedAt ?? null,
    windows: report.windows,
    balances: report.balances ?? [],
    details: report.details ?? [],
  };
}

function readingOf(entry: UsageReportEntry, now: number) {
  const { report, lastSuccessful, refreshDeferred } = entry;
  if (report.status === "available") {
    return {
      ...figures(report),
      // A deferred refresh's `fetchedAt` is the attempt, not the read.
      fetchedAt: entry.successfulAt ?? (refreshDeferred ? null : entry.fetchedAt),
      error: refreshDeferred
        ? `${sentence(refreshDeferred.reason)}${retryText(refreshDeferred.retryAt, now)}`
        : null,
    };
  }
  if (lastSuccessful) {
    return {
      ...figures(lastSuccessful.report),
      fetchedAt: lastSuccessful.fetchedAt,
      error: entryFailure(entry, now),
      stale: true,
    };
  }
  return {
    status: report.status,
    planLabel: null,
    fetchedAt: entry.fetchedAt,
    windows: [],
    error: entryFailure(entry, now),
  };
}

export function reportToProviderUsage(entry: UsageReportEntry, now: number): ProviderUsage {
  const aliases = entry.providerInstances?.map((instance) => instance.label).join(" · ");
  const name = aliases || entry.sourceLabel;
  const account = entry.account.label?.trim();
  const identity = usageAccount({
    id: entry.id,
    sourceId: entry.sourceId,
    sourceLabel: entry.sourceLabel,
    accountLabel: account,
  });
  return {
    providerId: entry.sourceId,
    displayName: account ? `${name} (${account})` : name,
    sourceLabel: entry.sourceLabel,
    reportId: entry.id,
    accountName: identity.name,
    accountTag: identity.tag,
    attemptedAt: entry.fetchedAt,
    ...readingOf(entry, now),
  };
}
