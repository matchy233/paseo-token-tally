import { z } from "zod";
import type { QuotaProvider, QuotaSnapshotInput, QuotaWindowSeries } from "./quota.js";

const PROVIDER_MARKERS = [
  ["claude", ["claude", "anthropic"]],
  ["codex", ["codex", "openai"]],
  ["antigravity", ["antigravity", "gemini"]],
  ["grok", ["grok"]],
  ["cursor", ["cursor"]],
  ["opencode", ["opencode"]],
  ["muse", ["muse"]],
  ["copilot", ["copilot"]],
  ["kilo", ["kilo"]],
  ["mistral-vibe", ["mistral-vibe"]],
] as const satisfies readonly (readonly [QuotaProvider, readonly string[]])[];

/** Maps a Paseo provider ID (e.g. from `usage.list`) onto a known quota provider. */
export function knownProvider(providerId: string): QuotaProvider | null {
  const id = providerId.toLowerCase();
  if (id === "pi" || id === "token-tally-pi") return "pi";
  if (id === "omp" || id === "token-tally-omp" || id === "oh-my-pi") return "omp";
  return (
    PROVIDER_MARKERS.find(([, markers]) => markers.some((marker) => id.includes(marker)))?.[0] ??
    null
  );
}

/** Matches `client/limitAccounts.ts`: Claude's main weekly window is keyed as `seven_day`. */
export function normalizeQuotaWindowId(provider: QuotaProvider, windowId: string): string {
  return provider === "claude" && windowId === "weekly" ? "seven_day" : windowId;
}

/** Structural view of Paseo's `ProviderUsage` so shared/UI code has zero coupling to Paseo SDK types. */
export interface QuotaProviderWindowLike {
  readonly id: string;
  readonly label: string;
  readonly usedPct?: number | null;
  readonly remainingPct?: number | null;
  readonly resetsAt?: string | null;
  readonly durationSeconds?: number | null;
}

export interface QuotaProviderUsageLike {
  readonly providerId: string;
  readonly displayName: string;
  /** The account's own name when `displayName` carries provider aliases. */
  readonly accountName?: string;
  readonly status: string;
  readonly stale?: boolean;
  readonly fetchedAt?: string | null;
  readonly successfulAt?: string | null;
  readonly observedAt?: string | null;
  readonly planLabel?: string | null;
  readonly sourceLabel?: string | null;
  readonly error?: string | null;
  readonly windows: readonly QuotaProviderWindowLike[];
}

const UsageWindowSchema = z.object({
  id: z.string().min(1),
  label: z.string().min(1),
  usedPct: z.number().nullable().optional(),
  remainingPct: z.number().nullable().optional(),
  resetsAt: z.string().nullable().optional(),
  durationSeconds: z.number().nullable().optional(),
});

const UsageReportEntrySchema = z.object({
  id: z.string().optional(),
  sourceId: z.string().min(1),
  sourceLabel: z.string().optional(),
  account: z
    .object({
      label: z.string().optional(),
    })
    .optional(),
  stale: z.boolean().optional(),
  fetchedAt: z.string().nullable().optional(),
  successfulAt: z.string().nullable().optional(),
  refreshDeferred: z.unknown().optional(),
  report: z.object({
    status: z.string(),
    planLabel: z.string().nullable().optional(),
    observedAt: z.string().nullable().optional(),
    windows: z.array(UsageWindowSchema).default([]),
  }),
});

const UsageReportChangedEventSchema = z.object({
  type: z.literal("status"),
  payload: z.object({
    status: z.literal("usage_report_changed"),
    report: z.unknown(),
  }),
});

function extractEmail(displayName: string): string | undefined {
  const label = /\(([^()]*)\)\s*$/.exec(displayName)?.[1]?.trim();
  return label?.includes("@") ? label.toLowerCase() : undefined;
}

/** FNV-1a: a report id can identify the account, so only a short digest of it is ever shown. */
function reportTag(reportId: string): string {
  let hash = 0x811c9dc5;
  for (let index = 0; index < reportId.length; index += 1) {
    hash = Math.imul(hash ^ reportId.charCodeAt(index), 0x01000193);
  }
  return `#${(hash >>> 0).toString(16).padStart(8, "0").slice(0, 6)}`;
}

/**
 * What history keys a reported account on. A source can report several accounts without a label, so
 * those carry a tag of the report id; `<source>:default`, a source's only login, needs none.
 */
export function usageAccount(report: {
  readonly id?: string;
  readonly sourceId: string;
  readonly sourceLabel?: string;
  readonly accountLabel?: string;
}): { readonly name: string; readonly tag?: string } {
  const label = report.accountLabel?.trim();
  if (label) return { name: label };
  const source = report.sourceLabel?.trim() || report.sourceId;
  if (!report.id || report.id === `${report.sourceId}:default`) return { name: source };
  const tag = reportTag(report.id);
  return { name: `${source} ${tag}`, tag };
}

function parsePositiveTimestampMs(value: string | null | undefined): number | null {
  if (!value) return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

const clampPercent = (value: number) => Math.max(0, Math.min(100, value));

/** Readings of one account. The first usable date counts; an undated reading is never dated now. */
function accountSnapshots(
  providerId: string,
  accountName: string,
  planLabel: string | null | undefined,
  dates: readonly (string | null | undefined)[],
  windows: readonly QuotaProviderWindowLike[],
): QuotaSnapshotInput[] {
  const provider = knownProvider(providerId);
  const capturedAtMs = dates.map(parsePositiveTimestampMs).find((at) => at !== null);
  if (provider === null || capturedAtMs === undefined) return [];
  const accountLabel = extractEmail(accountName) || accountName.trim() || provider;
  return windows.flatMap((window): QuotaSnapshotInput[] => {
    const { remainingPct, durationSeconds } = window;
    const used = window.usedPct ?? (remainingPct == null ? null : clampPercent(100 - remainingPct));
    if (used === null || !Number.isFinite(used)) return [];
    const usedPct = clampPercent(used);
    return [
      {
        provider,
        accountKey: accountLabel.toLowerCase(),
        accountLabel,
        planLabel: planLabel ?? null,
        windowId: normalizeQuotaWindowId(provider, window.id),
        windowLabel: window.label,
        durationSeconds:
          durationSeconds != null && durationSeconds > 0 ? Math.round(durationSeconds) : null,
        capturedAtMs,
        usedPct,
        remainingPct:
          remainingPct != null && Number.isFinite(remainingPct)
            ? clampPercent(remainingPct)
            : 100 - usedPct,
        resetsAtMs: parsePositiveTimestampMs(window.resetsAt),
        source: "paseo",
      },
    ];
  });
}

/**
 * Converts a single pushed Paseo `UsageReportEntry` (from `status.usage_report_changed`)
 * into normalized quota snapshots. Strictly skips unavailable/stale entries and entries
 * lacking a trustworthy per-report timestamp.
 */
export function usageReportToQuotaSnapshots(rawReport: unknown): QuotaSnapshotInput[] {
  const { data: entry } = UsageReportEntrySchema.safeParse(rawReport);
  if (!entry || entry.stale || entry.report.status !== "available") return [];
  const { observedAt, planLabel, windows } = entry.report;
  return accountSnapshots(
    entry.sourceId,
    usageAccount({ ...entry, accountLabel: entry.account?.label }).name,
    planLabel,
    // A deferred refresh was fetched without a new reading.
    [observedAt, entry.successfulAt, entry.refreshDeferred == null ? entry.fetchedAt : null],
    windows,
  );
}

/** Parses a `status.usage_report_changed` outbound event into normalized quota snapshots. */
export function parseUsageReportChangedEvent(message: unknown): QuotaSnapshotInput[] {
  const { data } = UsageReportChangedEventSchema.safeParse(message);
  return data ? usageReportToQuotaSnapshots(data.payload.report) : [];
}

/**
 * Converts the limit cards' accounts into quota history snapshots, keyed like
 * `usageReportToQuotaSnapshots`: stale and undated readings are skipped.
 */
export function providerUsageToQuotaSnapshots(
  providers: readonly QuotaProviderUsageLike[],
): QuotaSnapshotInput[] {
  return providers
    .filter((usage) => usage.status === "available" && usage.stale !== true)
    .flatMap((usage) =>
      accountSnapshots(
        usage.providerId,
        usage.accountName ?? usage.displayName,
        usage.planLabel,
        [usage.observedAt, usage.successfulAt, usage.fetchedAt],
        usage.windows,
      ),
    );
}

const PROVIDER_PRIORITY: readonly QuotaProvider[] = [
  "codex",
  "claude",
  "antigravity",
  "cursor",
  "opencode",
  "grok",
  "pi",
  "muse",
  "copilot",
  "omp",
  "kilo",
  "mistral-vibe",
];

function seriesPriority(entry: QuotaWindowSeries): number {
  // Prefer weekly / longer windows first since they best match the 30-day drawdown chart.
  const isWeekly =
    entry.windowId.includes("week") ||
    entry.windowId.includes("seven_day") ||
    (entry.durationSeconds ?? 0) >= 6 * 24 * 3600;
  return PROVIDER_PRIORITY.indexOf(entry.provider) * 10 + (isWeekly ? 0 : 1);
}

export function sortQuotaSeries(
  series: readonly QuotaWindowSeries[],
  visible?: ReadonlySet<QuotaProvider>,
): QuotaWindowSeries[] {
  return series
    .filter((entry) => !visible || visible.has(entry.provider))
    .sort(
      (a, b) =>
        seriesPriority(a) - seriesPriority(b) ||
        a.accountLabel.localeCompare(b.accountLabel) ||
        a.windowLabel.localeCompare(b.windowLabel),
    );
}

export function quotaSeriesKey(
  entry: Pick<QuotaWindowSeries, "provider" | "accountKey" | "windowId">,
): string {
  return `${entry.provider}:${entry.accountKey}:${entry.windowId}`;
}

const SHORT_DATE = { month: "short", day: "numeric" } as const;

export function formatShortDateTime(ms: number): string {
  return new Intl.DateTimeFormat(undefined, {
    ...SHORT_DATE,
    hour: "numeric",
    minute: "2-digit",
  }).format(ms);
}

export function formatShortDate(ms: number): string {
  return new Intl.DateTimeFormat(undefined, SHORT_DATE).format(ms);
}

export function formatRelativeTime(targetMs: number, nowMs: number): string {
  const ahead = targetMs >= nowMs;
  const minutes = Math.round(Math.abs(targetMs - nowMs) / 60_000);
  if (minutes < 1) return ahead ? "in <1m" : "just now";
  const days = Math.floor(minutes / 1440);
  const hours = Math.floor(minutes / 60) % 24;
  const span = [
    days > 0 && `${days}d`,
    hours > 0 && `${hours}h`,
    days === 0 && minutes % 60 > 0 && `${minutes % 60}m`,
  ];
  const text = span.filter(Boolean).join(" ");
  return ahead ? `in ${text}` : `${text} ago`;
}
