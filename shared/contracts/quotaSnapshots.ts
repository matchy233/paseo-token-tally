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
    PROVIDER_MARKERS.find(([, markers]) =>
      markers.some((marker) => id.includes(marker)),
    )?.[0] ?? null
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

function resolveAccountIdentity(provider: QuotaProvider, displayName: string): {
  accountKey: string;
  accountLabel: string;
} {
  const email = extractEmail(displayName);
  const trimmedName = displayName.trim();
  const accountKey = email || trimmedName.toLowerCase() || provider;
  const accountLabel = email || trimmedName || provider;
  return { accountKey, accountLabel };
}

function windowsToQuotaSnapshots(args: {
  readonly provider: QuotaProvider;
  readonly accountKey: string;
  readonly accountLabel: string;
  readonly planLabel: string | null;
  readonly capturedAtMs: number;
  readonly windows: readonly QuotaProviderWindowLike[];
}): QuotaSnapshotInput[] {
  const snapshots: QuotaSnapshotInput[] = [];
  for (const win of args.windows) {
    const used =
      win.usedPct ??
      (win.remainingPct == null ? null : Math.max(0, Math.min(100, 100 - win.remainingPct)));
    if (used === null || !Number.isFinite(used)) continue;
    const clampedUsed = Math.max(0, Math.min(100, used));
    const remaining =
      win.remainingPct != null && Number.isFinite(win.remainingPct)
        ? Math.max(0, Math.min(100, win.remainingPct))
        : Math.max(0, Math.min(100, 100 - clampedUsed));
    const resetsAtMs = parsePositiveTimestampMs(win.resetsAt);
    snapshots.push({
      provider: args.provider,
      accountKey: args.accountKey,
      accountLabel: args.accountLabel,
      planLabel: args.planLabel,
      windowId: normalizeQuotaWindowId(args.provider, win.id),
      windowLabel: win.label,
      durationSeconds:
        win.durationSeconds != null && win.durationSeconds > 0
          ? Math.round(win.durationSeconds)
          : null,
      capturedAtMs: args.capturedAtMs,
      usedPct: clampedUsed,
      remainingPct: remaining,
      resetsAtMs,
      source: "paseo",
    });
  }
  return snapshots;
}

/**
 * Converts a single pushed Paseo `UsageReportEntry` (from `status.usage_report_changed`)
 * into normalized quota snapshots. Strictly skips unavailable/stale entries and entries
 * lacking a trustworthy per-report timestamp — never synthesizes `Date.now()`.
 */
export function usageReportToQuotaSnapshots(rawReport: unknown): QuotaSnapshotInput[] {
  const parsed = UsageReportEntrySchema.safeParse(rawReport);
  if (!parsed.success) return [];
  const entry = parsed.data;
  if (entry.stale === true) return [];
  if (entry.report.status !== "available") return [];

  const provider = knownProvider(entry.sourceId);
  if (provider === null) return [];

  const hasDeferredRefresh = entry.refreshDeferred !== undefined && entry.refreshDeferred !== null;
  const capturedAtMs =
    parsePositiveTimestampMs(entry.report.observedAt) ??
    parsePositiveTimestampMs(entry.successfulAt) ??
    (hasDeferredRefresh ? null : parsePositiveTimestampMs(entry.fetchedAt));
  if (capturedAtMs === null) return [];

  const account = usageAccount({ ...entry, accountLabel: entry.account?.label });
  const { accountKey, accountLabel } = resolveAccountIdentity(provider, account.name);

  return windowsToQuotaSnapshots({
    provider,
    accountKey,
    accountLabel,
    planLabel: entry.report.planLabel ?? null,
    capturedAtMs,
    windows: entry.report.windows,
  });
}

/** Parses a `status.usage_report_changed` outbound event into normalized quota snapshots. */
export function parseUsageReportChangedEvent(message: unknown): QuotaSnapshotInput[] {
  const parsed = UsageReportChangedEventSchema.safeParse(message);
  if (!parsed.success) return [];
  return usageReportToQuotaSnapshots(parsed.data.payload.report);
}

/**
 * Converts the limit cards' accounts into quota history snapshots, keyed like
 * `usageReportToQuotaSnapshots`: stale and undated readings are skipped, never dated now.
 */
export function providerUsageToQuotaSnapshots(
  providers: readonly QuotaProviderUsageLike[],
): QuotaSnapshotInput[] {
  const snapshots: QuotaSnapshotInput[] = [];
  for (const usage of providers) {
    if (usage.status !== "available" || usage.stale === true) continue;
    const provider = knownProvider(usage.providerId);
    if (provider === null) continue;
    const capturedAtMs =
      parsePositiveTimestampMs(usage.observedAt) ??
      parsePositiveTimestampMs(usage.successfulAt) ??
      parsePositiveTimestampMs(usage.fetchedAt);
    if (capturedAtMs === null) continue;
    const { accountKey, accountLabel } = resolveAccountIdentity(
      provider,
      usage.accountName ?? usage.displayName,
    );

    snapshots.push(
      ...windowsToQuotaSnapshots({
        provider,
        accountKey,
        accountLabel,
        planLabel: usage.planLabel ?? null,
        capturedAtMs,
        windows: usage.windows,
      }),
    );
  }
  return snapshots;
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
  const providerRank = PROVIDER_PRIORITY.indexOf(entry.provider);
  const pScore = providerRank < 0 ? 50 : providerRank;
  // Prefer weekly / longer windows first since they best match the 30-day drawdown chart.
  const isWeekly =
    entry.windowId.includes("week") ||
    entry.windowId.includes("seven_day") ||
    (entry.durationSeconds ?? 0) >= 6 * 24 * 3600;
  return pScore * 10 + (isWeekly ? 0 : 1);
}

export function sortQuotaSeries(
  series: readonly QuotaWindowSeries[],
  visible?: ReadonlySet<QuotaProvider>,
): QuotaWindowSeries[] {
  const filtered = visible ? series.filter((entry) => visible.has(entry.provider)) : [...series];
  return [...filtered].sort(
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

export function formatShortDateTime(ms: number): string {
  return new Intl.DateTimeFormat(undefined, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  }).format(new Date(ms));
}

export function formatShortDate(ms: number): string {
  return new Intl.DateTimeFormat(undefined, {
    month: "short",
    day: "numeric",
  }).format(new Date(ms));
}

export function formatRelativeTime(targetMs: number, nowMs: number): string {
  const diffMs = targetMs - nowMs;
  const absMin = Math.round(Math.abs(diffMs) / 60_000);
  if (absMin < 1) return diffMs >= 0 ? "in <1m" : "just now";
  const days = Math.floor(absMin / (60 * 24));
  const hours = Math.floor((absMin % (60 * 24)) / 60);
  const mins = absMin % 60;
  const parts: string[] = [];
  if (days > 0) parts.push(`${days}d`);
  if (hours > 0) parts.push(`${hours}h`);
  if (days === 0 && mins > 0) parts.push(`${mins}m`);
  const span = parts.join(" ") || "1m";
  return diffMs >= 0 ? `in ${span}` : `${span} ago`;
}
