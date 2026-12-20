import type { QuotaSnapshotInput, QuotaWindowSeries } from "../shared/contracts/quota.js";
import type { UsageProvider } from "../shared/contracts/usage.js";
import { knownProvider } from "./aggregate.js";

/** Structural view of Paseo's `ProviderUsage` so `./ui` has zero coupling to Paseo SDK types. */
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
  readonly planLabel?: string | null;
  readonly sourceLabel?: string | null;
  readonly error?: string | null;
  readonly windows: readonly QuotaProviderWindowLike[];
}

function extractEmail(displayName: string): string | undefined {
  const label = /\(([^()]*)\)\s*$/.exec(displayName)?.[1]?.trim();
  return label?.includes("@") ? label.toLowerCase() : undefined;
}

/** Converts Paseo's `ProviderUsage[]` (including Claude, Codex, Antigravity) into quota history snapshots. */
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
    const capturedAtMs = usage.fetchedAt ? Date.parse(usage.fetchedAt) : nowMs;
    const safeCapturedAt = Number.isFinite(capturedAtMs) && capturedAtMs > 0 ? capturedAtMs : nowMs;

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
      const resetsAtMs = win.resetsAt ? Date.parse(win.resetsAt) : null;
      snapshots.push({
        provider,
        accountKey,
        accountLabel,
        planLabel: usage.planLabel ?? null,
        windowId: win.id,
        windowLabel: win.label,
        durationSeconds:
          win.durationSeconds != null && win.durationSeconds > 0
            ? Math.round(win.durationSeconds)
            : null,
        capturedAtMs: safeCapturedAt,
        usedPct: clampedUsed,
        remainingPct: remaining,
        resetsAtMs:
          resetsAtMs !== null && Number.isFinite(resetsAtMs) && resetsAtMs > 0 ? resetsAtMs : null,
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
