// Ported from T3 Code (MIT, Copyright (c) 2026 T3 Tools Inc.): the window kinds and labels T3's
// limit probes produce (apps/server/src/provider/{codex,claude}UsageLimits.ts, the Antigravity
// quota summary) and its notices (packages/shared/src/usageLimitsCopy.ts), applied to the usage
// reports Paseo has read.
import type {
  LimitAccount,
  LimitBalanceEntry,
  LimitWindow,
  LimitWindowKind,
} from "./limits.js";
import { accountEmail } from "./resetCredits.js";
import type { ProviderUsage, UsageBalanceReading } from "./usageReports.js";

export type { ProviderUsage } from "./usageReports.js";
type ProviderUsageWindow = ProviderUsage["windows"][number];

const SESSION_SECONDS = 5 * 60 * 60;
const WEEK_MINS = 7 * 24 * 60;
const MONTH_MINS = 30 * 24 * 60;

/** T3's provider order in its usage views, then the sources only Paseo has. */
const PROVIDER_ORDER = [
  "codex",
  "claude",
  "grok",
  "cursor",
  "opencode",
  "opencode-go",
  "antigravity",
  "pi",
  "muse",
  "copilot",
  "omp",
  "kilo",
  "kimi",
  "minimax",
  "zai",
  "openrouter-host",
];

const providerRank = (id: string) => {
  const rank = PROVIDER_ORDER.indexOf(id);
  return rank < 0 ? PROVIDER_ORDER.length : rank;
};

function kindForDuration(mins: number | undefined): LimitWindowKind {
  if (mins === undefined) return "other";
  if (mins >= MONTH_MINS) return "monthly";
  if (mins >= WEEK_MINS) return "weekly";
  return "session";
}

function labelForKind(kind: LimitWindowKind): string {
  return kind === "session" ? "Session" : kind === "weekly" ? "Weekly" : "Monthly";
}

function antigravityFamily(id: string, group: string | undefined): string {
  if (id.startsWith("gemini-argon-")) return group ?? "Gemini Argon";
  if (id.startsWith("gemini-carbon-")) return group ?? "Gemini Carbon";
  if (id.startsWith("gemini-")) return "Gemini";
  if (id.startsWith("3p-")) return "Claude & GPT (shared)";
  return group ?? id;
}

function antigravityLabel(window: ProviderUsageWindow, kind: LimitWindowKind): string {
  const parts = window.label.split(" · ");
  const group = parts.length > 1 ? parts[0] : undefined;
  const period =
    kind === "weekly"
      ? "Weekly"
      : window.durationSeconds === SESSION_SECONDS
        ? "5-hour"
        : (group ? parts.slice(1) : parts).join(" · ");
  return `${antigravityFamily(window.id, group)} · ${period}`;
}

function windowLabel(driver: string, window: ProviderUsageWindow, kind: LimitWindowKind): string {
  if (driver === "codex" && kind !== "other") return labelForKind(kind);
  if (driver === "antigravity") return antigravityLabel(window, kind);
  return window.label;
}

/** T3 keys Claude's main weekly window as `seven_day`, which blocked-session logic looks for. */
function windowId(driver: string, id: string): string {
  return driver === "claude" && id === "weekly" ? "seven_day" : id;
}

/** A missing, unreadable or epoch reset is no reset, as T3's probes drop non-positive times. */
function resetTime(resetsAt: string | null | undefined): string | undefined {
  if (!resetsAt) return undefined;
  const at = Date.parse(resetsAt);
  return Number.isFinite(at) && at > 0 ? resetsAt : undefined;
}

function usedPercent(window: ProviderUsageWindow): number | null {
  const used = window.usedPct ?? (window.remainingPct == null ? null : 100 - window.remainingPct);
  return used === null ? null : Math.max(0, Math.min(100, used));
}

// T3 keeps Codex's model-specific limits out of the plan rows.
const isCodexScoped = (window: ProviderUsageWindow) =>
  window.label.includes(" · ") || window.id.includes(":");

function limitWindow(driver: string, window: ProviderUsageWindow): LimitWindow | null {
  const used = usedPercent(window);
  if (used === null || (driver === "codex" && isCodexScoped(window))) return null;
  const seconds = window.durationSeconds ?? 0;
  const mins = seconds > 0 ? Math.round(seconds / 60) : undefined;
  // Vibe names its monthly allowances and reports no duration.
  const vibe = driver === "mistral-vibe";
  const kind = vibe ? "monthly" : kindForDuration(mins);
  return {
    id: windowId(driver, window.id),
    kind,
    label: windowLabel(driver, window, kind),
    shortLabel: vibe ? window.shortLabel : undefined,
    usedPercent: used,
    resetsAt: resetTime(window.resetsAt),
    windowDurationMins: mins,
  };
}

/** Codex reports its plan type raw; T3 names these tiers by price, so the plan keys follow. */
const CODEX_PLANS: Record<string, string> = { plus: "Plus", prolite: "Pro 100", pro: "Pro 200" };

/** Plan multipliers are keyed by the subscription name, e.g. Claude's "max 20x" reads "Max". */
function planOf(driver: string, planLabel: string | null): string | undefined {
  if (!planLabel) return undefined;
  if (driver === "codex") return CODEX_PLANS[planLabel.trim().toLowerCase()];
  if (driver !== "claude") return undefined;
  const word = planLabel.trim().split(/\s+/)[0]!;
  return word.charAt(0).toUpperCase() + word.slice(1).toLowerCase();
}

/** "Claude (me@example.com)" names the Claude provider. */
const providerLabelOf = (displayName: string) =>
  displayName.replace(/\s*\([^)]*\)\s*$/, "") || displayName;

/** Finite numeric reading, or null when missing or non-finite. */
function finiteBalanceValue(value: number | null | undefined): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function limitBalance(balance: UsageBalanceReading): LimitBalanceEntry {
  return {
    id: balance.id,
    label: balance.label,
    ...(balance.shortLabel === undefined ? {} : { shortLabel: balance.shortLabel }),
    used: finiteBalanceValue(balance.used),
    remaining: finiteBalanceValue(balance.remaining),
    limit: finiteBalanceValue(balance.limit),
    unit: balance.unit,
    resetsAt: resetTime(balance.resetsAt) ?? null,
    ...(balance.tone === undefined ? {} : { tone: balance.tone }),
  };
}

/** A login that reports a balance instead of limit windows, such as a prepaid API key. */
export interface LimitBalance {
  readonly key: string;
  readonly driver: string;
  readonly providerLabel: string;
  readonly displayName: string;
  readonly reportId?: string;
  readonly balances?: readonly LimitBalanceEntry[];
  readonly details: NonNullable<ProviderUsage["details"]>;
}

/** A login whose limits could not be read, or that reports none. */
export interface LimitProblem {
  readonly key: string;
  readonly driver: string;
  readonly providerLabel: string;
  readonly displayName: string;
  readonly reportId?: string;
  readonly status: ProviderUsage["status"];
  readonly message: string;
}

function readProblem(usage: ProviderUsage, windows: readonly LimitWindow[]): string | null {
  if (usage.status !== "available") return usage.error ?? "Could not read limits.";
  return windows.length === 0 ? "No limits reported." : null;
}

function limitAccount(
  usage: ProviderUsage,
  key: string,
  windows: readonly LimitWindow[],
  accountBalances: readonly LimitBalanceEntry[],
): LimitAccount {
  return {
    key,
    driver: usage.providerId,
    providerLabel: providerLabelOf(usage.displayName),
    displayName: usage.displayName,
    accountName: usage.accountName,
    reportId: usage.reportId,
    email: accountEmail(usage.accountName ?? usage.displayName),
    plan: planOf(usage.providerId, usage.planLabel),
    planLabel: usage.planLabel?.trim() || undefined,
    source: usage.sourceLabel?.trim() || undefined,
    ...(accountBalances.length > 0 ? { balances: accountBalances } : {}),
    checkedAt: usage.fetchedAt ?? new Date(0).toISOString(),
    windows,
  };
}

/** Cards that would read alike show the tag their history is keyed on. */
function tellApart(providers: readonly ProviderUsage[]): readonly ProviderUsage[] {
  const counts = new Map<string, number>();
  for (const { displayName } of providers) {
    counts.set(displayName, (counts.get(displayName) ?? 0) + 1);
  }
  return providers.map((usage) =>
    usage.accountTag && counts.get(usage.displayName)! > 1
      ? { ...usage, displayName: `${usage.displayName} (${usage.accountTag})` }
      : usage,
  );
}

export function limitAccounts(providers: readonly ProviderUsage[]): {
  readonly accounts: LimitAccount[];
  readonly balances: LimitBalance[];
  readonly problems: LimitProblem[];
} {
  const accounts: LimitAccount[] = [];
  const balances: LimitBalance[] = [];
  const problems: LimitProblem[] = [];
  tellApart(providers).forEach((usage, index) => {
    const driver = usage.providerId;
    const windows = usage.windows.flatMap((window) => limitWindow(driver, window) ?? []);
    const accountBalances = (usage.balances ?? []).map(limitBalance);
    const details = usage.details ?? [];
    const key = usage.reportId ?? `${driver}:${index}`;
    const { reportId } = usage;
    if (
      usage.status === "available" &&
      windows.length === 0 &&
      (accountBalances.length > 0 || details.length > 0)
    ) {
      balances.push({
        key,
        reportId,
        driver,
        providerLabel: providerLabelOf(usage.displayName),
        displayName: usage.displayName,
        ...(accountBalances.length > 0 ? { balances: accountBalances } : {}),
        details,
      });
      return;
    }
    const message = readProblem(usage, windows);
    if (message) {
      const { displayName, status } = usage;
      const providerLabel = providerLabelOf(displayName);
      problems.push({ key, reportId, driver, providerLabel, displayName, status, message });
      return;
    }
    accounts.push(limitAccount(usage, key, windows, accountBalances));
  });
  accounts.sort((left, right) => providerRank(left.driver) - providerRank(right.driver));
  return { accounts, balances, problems };
}
