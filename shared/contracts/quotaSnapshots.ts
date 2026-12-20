import type { QuotaSnapshotInput, QuotaWindowSeries } from "./quota.js";
import type { UsageProvider } from "./usage.js";

const PROVIDER_MARKERS = [
  ["claude", ["claude", "anthropic"]],
  ["codex", ["codex", "openai"]],
  ["antigravity", ["antigravity", "gemini"]],
  ["grok", ["grok"]],
  ["cursor", ["cursor"]],
  ["opencode", ["opencode"]],
  ["muse", ["muse"]],
] as const satisfies readonly (readonly [UsageProvider, readonly string[]])[];

/** Maps a Paseo provider ID (e.g. from `listUsage`) onto a known usage provider. */
export function knownProvider(providerId: string): UsageProvider | null {
  const id = providerId.toLowerCase();
  if (id === "pi") return "pi";
  return (
    PROVIDER_MARKERS.find(([, markers]) =>
      markers.some((marker) => id.includes(marker)),
    )?.[0] ?? null
  );
}

/** Matches `client/limitAccounts.ts`: Claude's main weekly window is keyed as `seven_day`. */
export function normalizeQuotaWindowId(provider: UsageProvider, windowId: string): string {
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
  readonly status: string;
  readonly fetchedAt?: string | null;
  readonly observedAt?: string | null;
  readonly planLabel?: string | null;
  readonly sourceLabel?: string | null;
  readonly error?: string | null;
  readonly windows: readonly QuotaProviderWindowLike[];
}

function extractEmail(displayName: string): string | undefined {
  const label = /\(([^()]*)\)\s*$/.exec(displayName)?.[1]?.trim();
  return label?.includes("@") ? label.toLowerCase() : undefined;
}

function parsePositiveTimestampMs(value: string | null | undefined): number | null {
  if (!value) return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

/** Converts Paseo's `ProviderUsage[]` (including Claude, Codex, Antigravity) into normalized quota history snapshots. */
export function providerUsageToQuotaSnapshots(
  providers: readonly QuotaProviderUsageLike[],
  nowMs: number,
): QuotaSnapshotInput[] {
  const snapshots: QuotaSnapshotInput[] = [];
  for (const usage of providers) {
    if (usage.status !== "available") continue;
    const provider = knownProvider(usage.providerId);
    if (provider === null) continue;
    const email = extractEmail(usage.displayName);
    const trimmedName = usage.displayName.trim();
    const accountKey = email || trimmedName.toLowerCase() || provider;
    const accountLabel = email || trimmedName || provider;
    const safeCapturedAt =
      parsePositiveTimestampMs(usage.observedAt) ??
      parsePositiveTimestampMs(usage.fetchedAt) ??
      nowMs;

    for (const win of usage.windows) {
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
        provider,
        accountKey,
        accountLabel,
        planLabel: usage.planLabel ?? null,
        windowId: normalizeQuotaWindowId(provider, win.id),
        windowLabel: win.label,
        durationSeconds:
          win.durationSeconds != null && win.durationSeconds > 0
            ? Math.round(win.durationSeconds)
            : null,
        capturedAtMs: safeCapturedAt,
        usedPct: clampedUsed,
        remainingPct: remaining,
        resetsAtMs,
        source: "paseo",
      });
    }
  }
  return snapshots;
}

const PROVIDER_PRIORITY: readonly UsageProvider[] = [
  "codex",
  "claude",
  "antigravity",
  "cursor",
  "opencode",
  "grok",
  "pi",
  "muse",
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
  visible?: ReadonlySet<UsageProvider>,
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
