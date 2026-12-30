import type { AntigravityLoginLimits } from "../../shared/contracts/antigravityLimits.js";
import type { ClaudeLoginLimits } from "../../shared/contracts/claudeLimits.js";
import type { QuotaSnapshotInput, QuotaSnapshotSource } from "../../shared/contracts/quota.js";
import { normalizeQuotaWindowId } from "../../shared/contracts/quotaSnapshots.js";
import { asObject, type Fields, finiteNumber, isString } from "../json.js";

/** Rollouts name no account, so their history has a key no signed-in account can have. */
export const CODEX_PASSIVE_ACCOUNT_KEY = "codex-passive";

const ACCOUNT_LABELS = new Map([
  [CODEX_PASSIVE_ACCOUNT_KEY, "Local history"],
  ["codex-local", "Codex"],
]);

export const defaultAccountLabel = (accountKey: string): string =>
  ACCOUNT_LABELS.get(accountKey) ?? accountKey;

const percent = (value: number): number => Math.max(0, Math.min(100, value));

function firstNumber(fields: Fields, ...names: readonly string[]): number | null {
  for (const name of names) {
    const value = finiteNumber(fields[name]);
    if (value !== null) return value;
  }
  return null;
}

/** Reads Unix seconds, which some providers write as milliseconds, or a date text. */
export function parseEpochMs(value: unknown): number | null {
  const ms =
    typeof value === "number"
      ? Math.round(value > 1e12 ? value : value * 1000)
      : typeof value === "string"
        ? Date.parse(value)
        : null;
  return ms !== null && Number.isFinite(ms) && ms > 0 ? ms : null;
}

export function codexWindowMeta(
  slot: "primary" | "secondary",
  windowMinutes: number | null,
): {
  readonly windowId: string;
  readonly windowLabel: string;
  readonly durationSeconds: number | null;
} {
  const fiveHour = { windowId: "five_hour", windowLabel: "5-hour" };
  const weekly = { windowId: "weekly", windowLabel: "Weekly" };
  if (windowMinutes === null || windowMinutes < 60) {
    return slot === "primary"
      ? { ...fiveHour, durationSeconds: 5 * 60 * 60 }
      : { ...weekly, durationSeconds: 7 * 24 * 60 * 60 };
  }
  const hours = Math.round(windowMinutes / 60);
  const days = windowMinutes / (24 * 60);
  const window =
    days >= 6 && days <= 8
      ? weekly
      : days >= 1
        ? { windowId: `${Math.round(days)}d`, windowLabel: `${Math.round(days)}-day` }
        : hours === 5
          ? fiveHour
          : { windowId: `${hours}h`, windowLabel: `${hours}-hour` };
  return { ...window, durationSeconds: windowMinutes * 60 };
}

/** Codex reports the same limits through `account/rateLimits/read` and in its rollouts. */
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
  const limits = asObject(rawRateLimits);
  if (limits === null) return [];
  const plan = [limits["planType"], limits["plan_type"], meta.planType].find(isString);
  const accountKey = meta.accountKey.trim().toLowerCase() || "codex-local";
  return (["primary", "secondary"] as const).flatMap((slot): QuotaSnapshotInput[] => {
    const window = asObject(limits[slot]);
    const used = window && firstNumber(window, "usedPercent", "used_percent", "utilization");
    if (window === null || used === null) return [];
    const minutes = firstNumber(
      window,
      "windowDurationMins",
      "window_minutes",
      "window_duration_mins",
    );
    return [
      {
        provider: "codex",
        accountKey,
        accountLabel: meta.accountLabel?.trim() || defaultAccountLabel(accountKey),
        planLabel: plan ? plan.charAt(0).toUpperCase() + plan.slice(1) : null,
        ...codexWindowMeta(slot, minutes === null ? null : Math.round(minutes)),
        capturedAtMs: meta.capturedAtMs,
        usedPct: percent(used),
        remainingPct: 100 - percent(used),
        resetsAtMs: parseEpochMs(window["resetsAt"]) ?? parseEpochMs(window["resets_at"]),
        source: meta.source,
      },
    ];
  });
}

function loginSnapshots(
  accounts: readonly (ClaudeLoginLimits | AntigravityLoginLimits)[],
  login: Pick<QuotaSnapshotInput, "provider" | "source"> & { readonly accountLabel: string },
  nowMs: number,
): QuotaSnapshotInput[] {
  return accounts.flatMap(({ email: rawEmail, planLabel, fetchedAt, windows }) => {
    const email = rawEmail.trim();
    return windows.flatMap(({ id, label, durationSeconds, usedPct, resetsAt }) =>
      finiteNumber(usedPct) === null || usedPct === null
        ? []
        : {
            ...login,
            accountKey: email.toLowerCase() || login.provider,
            accountLabel: email || login.accountLabel,
            planLabel,
            windowId: normalizeQuotaWindowId(login.provider, id),
            windowLabel: label,
            durationSeconds,
            capturedAtMs: parseEpochMs(fetchedAt) ?? nowMs,
            usedPct: percent(usedPct),
            remainingPct: 100 - percent(usedPct),
            resetsAtMs: parseEpochMs(resetsAt),
          },
    );
  });
}

export const antigravityLimitsToSnapshots = (
  accounts: readonly AntigravityLoginLimits[],
  nowMs = Date.now(),
): QuotaSnapshotInput[] =>
  loginSnapshots(
    accounts,
    { provider: "antigravity", accountLabel: "Antigravity", source: "cli" },
    nowMs,
  );

export const claudeLimitsToSnapshots = (
  accounts: readonly ClaudeLoginLimits[],
  nowMs = Date.now(),
): QuotaSnapshotInput[] =>
  loginSnapshots(accounts, { provider: "claude", accountLabel: "Claude", source: "oauth" }, nowMs);
