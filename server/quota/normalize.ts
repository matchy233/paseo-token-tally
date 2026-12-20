import type { AntigravityLoginLimits } from "../../shared/contracts/antigravityLimits.js";
import type { ClaudeLoginLimits } from "../../shared/contracts/claudeLimits.js";
import type { QuotaSnapshotInput, QuotaSnapshotSource } from "../../shared/contracts/quota.js";
import { normalizeQuotaWindowId } from "../../shared/contracts/quotaSnapshots.js";

function finiteNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

export function parseEpochMs(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) {
    if (value <= 0) return null;
    // Providers emit Unix seconds (e.g. 1765000000), or occasionally milliseconds.
    return value > 1e12 ? Math.round(value) : Math.round(value * 1000);
  }
  if (typeof value === "string") {
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
  }
  return null;
}

export function codexWindowMeta(
  slot: "primary" | "secondary",
  windowMinutes: number | null,
): {
  readonly windowId: string;
  readonly windowLabel: string;
  readonly durationSeconds: number | null;
} {
  const durationSeconds = windowMinutes !== null ? windowMinutes * 60 : null;
  if (windowMinutes !== null && windowMinutes > 0) {
    if (windowMinutes >= 6 * 24 * 60 && windowMinutes <= 8 * 24 * 60) {
      return { windowId: "weekly", windowLabel: "Weekly", durationSeconds };
    }
    if (windowMinutes >= 24 * 60) {
      const days = Math.round(windowMinutes / (24 * 60));
      return { windowId: `${days}d`, windowLabel: `${days}-day`, durationSeconds };
    }
    if (windowMinutes >= 60) {
      const hours = Math.round(windowMinutes / 60);
      return {
        windowId: hours === 5 ? "five_hour" : `${hours}h`,
        windowLabel: hours === 5 ? "5-hour" : `${hours}-hour`,
        durationSeconds,
      };
    }
  }
  return slot === "primary"
    ? { windowId: "five_hour", windowLabel: "5-hour", durationSeconds: 5 * 60 * 60 }
    : { windowId: "weekly", windowLabel: "Weekly", durationSeconds: 7 * 24 * 60 * 60 };
}

/**
 * Shared normalizer for Codex rate-limit payloads emitted by both `codex app-server`
 * (`account/rateLimits/read`) and local Codex rollout JSONL logs (`token_count.rate_limits`).
 */
export function parseCodexRateLimitsPayload(
  rawRateLimits: unknown,
  meta: {
    readonly accountKey: string;
    readonly accountLabel?: string | null;
    readonly planType?: string | null;
    readonly capturedAtMs: number;
    readonly source: QuotaSnapshotSource;
  },
): QuotaSnapshotInput[] {
  if (typeof rawRateLimits !== "object" || rawRateLimits === null) return [];
  const obj = rawRateLimits as Record<string, unknown>;
  const planRaw =
    (typeof obj["planType"] === "string" ? obj["planType"] : null) ??
    (typeof obj["plan_type"] === "string" ? obj["plan_type"] : null) ??
    meta.planType ??
    null;
  const planLabel = planRaw ? planRaw.charAt(0).toUpperCase() + planRaw.slice(1) : null;
  const accountKey = meta.accountKey.trim().toLowerCase() || "codex-local";
  const accountLabel =
    meta.accountLabel?.trim() ||
    (accountKey === "codex-passive"
      ? "Local history"
      : accountKey === "codex-local"
        ? "Codex"
        : accountKey);
  const snapshots: QuotaSnapshotInput[] = [];

  for (const slot of ["primary", "secondary"] as const) {
    const raw = obj[slot];
    if (typeof raw !== "object" || raw === null) continue;
    const win = raw as Record<string, unknown>;
    const used =
      finiteNumber(win["usedPercent"]) ??
      finiteNumber(win["used_percent"]) ??
      finiteNumber(win["utilization"]);
    if (used === null) continue;
    const clampedUsed = Math.max(0, Math.min(100, used));
    const rawMinutes =
      finiteNumber(win["windowDurationMins"]) ??
      finiteNumber(win["window_minutes"]) ??
      finiteNumber(win["window_duration_mins"]);
    const mins = rawMinutes !== null && rawMinutes > 0 ? Math.round(rawMinutes) : null;
    const resetsAtMs = parseEpochMs(win["resetsAt"]) ?? parseEpochMs(win["resets_at"]);
    const info = codexWindowMeta(slot, mins);
    snapshots.push({
      provider: "codex",
      accountKey,
      accountLabel,
      planLabel,
      windowId: info.windowId,
      windowLabel: info.windowLabel,
      durationSeconds: info.durationSeconds,
      capturedAtMs: meta.capturedAtMs,
      usedPct: clampedUsed,
      remainingPct: Math.max(0, Math.min(100, 100 - clampedUsed)),
      resetsAtMs,
      source: meta.source,
    });
  }
  return snapshots;
}

/** Pure converter turning Antigravity CLI login limit readings into normalized quota snapshots. */
export function antigravityLimitsToSnapshots(
  accounts: readonly AntigravityLoginLimits[],
  nowMs = Date.now(),
): QuotaSnapshotInput[] {
  const snapshots: QuotaSnapshotInput[] = [];
  for (const account of accounts) {
    const capturedAtMs = account.fetchedAt ? Date.parse(account.fetchedAt) : nowMs;
    const safeCapturedAt =
      Number.isFinite(capturedAtMs) && capturedAtMs > 0 ? capturedAtMs : nowMs;
    for (const win of account.windows) {
      if (win.usedPct === null || !Number.isFinite(win.usedPct)) continue;
      const usedPct = Math.max(0, Math.min(100, win.usedPct));
      const resetsAtMs = win.resetsAt ? Date.parse(win.resetsAt) : null;
      snapshots.push({
        provider: "antigravity",
        accountKey: account.email.trim().toLowerCase() || "antigravity",
        accountLabel: account.email.trim() || "Antigravity",
        planLabel: account.planLabel,
        windowId: win.id,
        windowLabel: win.label,
        durationSeconds: win.durationSeconds,
        capturedAtMs: safeCapturedAt,
        usedPct,
        remainingPct: Math.max(0, Math.min(100, 100 - usedPct)),
        resetsAtMs:
          resetsAtMs !== null && Number.isFinite(resetsAtMs) && resetsAtMs > 0 ? resetsAtMs : null,
        source: "cli",
      });
    }
  }
  return snapshots;
}

/** Pure converter turning Claude OAuth login limit readings into normalized quota snapshots. */
export function claudeLimitsToSnapshots(
  accounts: readonly ClaudeLoginLimits[],
  nowMs = Date.now(),
): QuotaSnapshotInput[] {
  const snapshots: QuotaSnapshotInput[] = [];
  for (const account of accounts) {
    const capturedAtMs = account.fetchedAt ? Date.parse(account.fetchedAt) : nowMs;
    const safeCapturedAt =
      Number.isFinite(capturedAtMs) && capturedAtMs > 0 ? capturedAtMs : nowMs;
    for (const win of account.windows) {
      if (win.usedPct === null || !Number.isFinite(win.usedPct)) continue;
      const usedPct = Math.max(0, Math.min(100, win.usedPct));
      const resetsAtMs = win.resetsAt ? Date.parse(win.resetsAt) : null;
      snapshots.push({
        provider: "claude",
        accountKey: account.email.trim().toLowerCase() || "claude",
        accountLabel: account.email.trim() || "Claude",
        planLabel: account.planLabel,
        windowId: normalizeQuotaWindowId("claude", win.id),
        windowLabel: win.label,
        durationSeconds: win.durationSeconds,
        capturedAtMs: safeCapturedAt,
        usedPct,
        remainingPct: Math.max(0, Math.min(100, 100 - usedPct)),
        resetsAtMs:
          resetsAtMs !== null && Number.isFinite(resetsAtMs) && resetsAtMs > 0 ? resetsAtMs : null,
        source: "oauth",
      });
    }
  }
  return snapshots;
}
