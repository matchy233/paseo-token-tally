// Ported from T3 Code (MIT, Copyright (c) 2026 T3 Tools Inc.):
// apps/server/src/usage/cliproxyApi.ts and apps/server/src/provider/codexUsageLimits.ts.
// Reads Codex, Claude, and Grok accounts through a CLIProxyAPI hub management API.
import { createHash } from "node:crypto";
import { z } from "zod";

import type {
  ExternalResetCredits,
  ExternalUsageAccount,
  ExternalUsageWindow,
} from "../../shared/externalUsage.js";
import type { ResetCreditOutcome } from "../../shared/resetCredits.js";

export type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

export interface CliproxyHub {
  readonly id: string;
  readonly url: string;
  readonly managementKey: string;
}

export interface HubReadResult {
  readonly accounts: ExternalUsageAccount[];
  readonly unreadProviders: string[];
}

export type HubProviderKind = "claude" | "codex" | "grok";

export interface HubTarget {
  readonly id: string;
  readonly label: string;
  readonly email?: string;
  readonly workspaceId?: string;
  readonly accountIdentity?: string;
}

/** The Paseo usage provider an auth-file provider name maps to, if Token Tally reads it. */
export function hubProviderKind(provider: string): HubProviderKind | undefined {
  return HUB_PROVIDERS.get(provider)?.provider;
}

interface HubDeps {
  readonly fetch: FetchLike;
  readonly now: () => number;
}

const SESSION_MINS = 5 * 60;
const WEEK_MINS = 7 * 24 * 60;
const MONTH_MINS = 30 * 24 * 60;
const HUB_TIMEOUT_MS = 15_000;
const OPTIONAL_TIMEOUT_MS = 2_000;
const CODEX_BASE = "https://chatgpt.com/backend-api/wham";
const CREDIT_URL = `${CODEX_BASE}/rate-limit-reset-credits`;
const GROK_USAGE_URL = "https://cli-chat-proxy.grok.com/v1/billing?format=credits";
const GROK_CLI_VERSION = "1.0.77";

const AuthFile = z.object({
  id: z.string(),
  auth_index: z.string(),
  provider: z.string(),
  email: z.string().nullish(),
  disabled: z.boolean().optional(),
  id_token: z
    .object({
      chatgpt_account_id: z.string().nullish(),
      chatgpt_plan_type: z.string().nullish(),
      plan_type: z.string().nullish(),
    })
    .nullish(),
});
type AuthFile = z.infer<typeof AuthFile>;

const AuthFiles = z.object({ files: z.array(AuthFile) });
const AuthFileModels = z.object({ models: z.array(z.object({ id: z.string() })) });
const ApiResponse = z.object({ status_code: z.number(), body: z.string() });
const CodexWindow = z.object({
  used_percent: z.number(),
  reset_at: z.number().nullish(),
  limit_window_seconds: z.number().nullish(),
});
type CodexWindow = z.infer<typeof CodexWindow>;
const CodexUsage = z.object({
  plan_type: z.string().nullish(),
  rate_limit: z
    .object({
      primary_window: CodexWindow.nullish(),
      secondary_window: CodexWindow.nullish(),
    })
    .nullish(),
});
type CodexUsage = z.infer<typeof CodexUsage>;
const CreditList = z.object({
  credits: z.array(
    z.object({
      id: z.string(),
      status: z.string(),
      reset_type: z.string(),
      expires_at: z.string(),
    }),
  ),
});
const ClaudeWindow = z.object({
  utilization: z.number().nullish(),
  resets_at: z.string().nullish(),
});
const ClaudeUsage = z.object({
  five_hour: ClaudeWindow.nullish(),
  seven_day: ClaudeWindow.nullish(),
  extra_usage: z
    .object({
      is_enabled: z.boolean(),
      monthly_limit: z.number().nullish(),
      used_credits: z.number().nullish(),
      utilization: z.number().nullish(),
    })
    .nullish(),
  limits: z
    .array(
      z.object({
        kind: z.string(),
        percent: z.number().nullish(),
        resets_at: z.string().nullish(),
        scope: z
          .object({
            model: z.object({ id: z.string().nullish(), display_name: z.string().nullish() }).nullish(),
            surface: z
              .object({ id: z.string().nullish(), display_name: z.string().nullish() })
              .nullish(),
          })
          .nullish(),
      }),
    )
    .optional(),
});
const GrokUsage = z.object({
  config: z
    .object({
      creditUsagePercent: z.number().optional(),
      currentPeriod: z
        .object({
          type: z.string().optional(),
          start: z.unknown().optional(),
          end: z.string().optional(),
        })
        .optional(),
    })
    .optional(),
});
const ConsumeResponse = z.object({
  code: z.enum(["reset", "nothing_to_reset", "no_credit", "already_redeemed"]),
});

function clampPercent(value: number): number {
  return Math.max(0, Math.min(100, value));
}

function isoFromEpochSeconds(value: number | null | undefined): string | undefined {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) return undefined;
  const date = new Date(value * 1000);
  return Number.isNaN(date.getTime()) ? undefined : date.toISOString();
}

function isoFromString(value: string | null | undefined): string | undefined {
  if (!value) return undefined;
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) || parsed <= 0 ? undefined : new Date(parsed).toISOString();
}

function kindForDuration(mins: number): ExternalUsageWindow["kind"] {
  if (mins >= MONTH_MINS) return "monthly";
  if (mins >= WEEK_MINS) return "weekly";
  return "session";
}

function labelForKind(kind: ExternalUsageWindow["kind"]): string {
  return kind === "session" ? "Session" : kind === "weekly" ? "Weekly" : "Monthly";
}

function codexPlanLabel(planType: string | null | undefined): string | undefined {
  switch (planType) {
    case "free":
      return "ChatGPT Free Subscription";
    case "go":
      return "ChatGPT Go Subscription";
    case "plus":
      return "ChatGPT Plus Subscription";
    case "pro":
      return "ChatGPT Pro 200 Subscription";
    case "prolite":
      return "ChatGPT Pro 100 Subscription";
    case "promax":
      return "ChatGPT Pro 500 Subscription";
    case "self_serve_business_prolite":
      return "ChatGPT Business Premium Subscription";
    case "team":
    case "self_serve_business_usage_based":
    case "business":
      return "ChatGPT Business Subscription";
    case "ent26":
    case "enterprise_cbp_automation":
    case "enterprise_cbp_usage_based":
    case "enterprise":
      return "ChatGPT Enterprise Subscription";
    case "edu":
    case "edu_plus":
    case "edu_pro":
      return "ChatGPT Edu Subscription";
    case "unknown":
      return "ChatGPT Subscription";
    default:
      return undefined;
  }
}

function timeoutSignal(ms: number): AbortSignal {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ms);
  timer.unref?.();
  return controller.signal;
}

// Hub responses can contain credentials; expose only failure kind, HTTP status, or Node code.
function describeHubFailure(error: unknown, timeoutMs: number): string {
  if (error instanceof Error) {
    if (error.name === "AbortError" || error.name === "TimeoutError") {
      return `The hub did not answer within ${Math.round(timeoutMs / 1000)} seconds.`;
    }
    for (let cause: unknown = error.cause, depth = 0; cause instanceof Error && depth < 3; depth += 1) {
      const code = (cause as { readonly code?: unknown }).code;
      if (typeof code === "string" && /^[A-Z0-9_]{1,64}$/.test(code)) {
        if (
          ["DEPTH_ZERO_SELF_SIGNED_CERT", "SELF_SIGNED_CERT_IN_CHAIN", "UNABLE_TO_GET_ISSUER_CERT_LOCALLY", "UNABLE_TO_VERIFY_LEAF_SIGNATURE"].includes(code)
        ) {
          return `The hub's TLS certificate is not trusted (${code}). If it comes from a private CA, add that CA to NODE_EXTRA_CA_CERTS.`;
        }
        return `The hub request failed (${code}).`;
      }
      cause = cause.cause;
    }
  }
  return "The hub management request failed.";
}

function managementUrl(rawUrl: string, path: string): string {
  let base: URL;
  try {
    base = new URL(rawUrl);
  } catch {
    throw new Error("The hub URL is not valid.");
  }
  base.pathname = base.pathname.replace(/(\/management\.html)?\/?$/i, "/");
  return new URL(`v0/management/${path}`, base).toString();
}

async function hubJson(
  hub: CliproxyHub,
  deps: HubDeps,
  path: string,
  body?: unknown,
  timeoutMs = HUB_TIMEOUT_MS,
): Promise<unknown> {
  const url = managementUrl(hub.url, path);
  const headers: Record<string, string> = { Authorization: `Bearer ${hub.managementKey}` };
  if (body !== undefined) headers["Content-Type"] = "application/json";
  let response: Response;
  try {
    response = await deps.fetch(url, {
      method: body === undefined ? "GET" : "POST",
      headers,
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      redirect: "error",
      signal: timeoutSignal(timeoutMs),
    });
  } catch (error) {
    throw new Error(describeHubFailure(error, timeoutMs));
  }
  if (!response.ok) throw new Error(`The hub answered with HTTP ${response.status}.`);
  try {
    return await response.json();
  } catch {
    throw new Error("The hub returned an invalid response.");
  }
}

async function authFiles(hub: CliproxyHub, deps: HubDeps): Promise<AuthFile[]> {
  const parsed = AuthFiles.safeParse(await hubJson(hub, deps, "auth-files"));
  if (!parsed.success) throw new Error("The hub could not list accounts.");
  return parsed.data.files;
}

async function routedModels(
  hub: CliproxyHub,
  account: AuthFile,
  deps: HubDeps,
): Promise<string[] | undefined> {
  try {
    const raw = await hubJson(
      hub,
      deps,
      `auth-files/models?name=${encodeURIComponent(account.id)}`,
      undefined,
      OPTIONAL_TIMEOUT_MS,
    );
    const parsed = AuthFileModels.safeParse(raw);
    if (!parsed.success) return undefined;
    return parsed.data.models.flatMap(({ id }) => (id.trim() ? [id.trim()] : []));
  } catch {
    return undefined;
  }
}

async function apiCall(
  hub: CliproxyHub,
  deps: HubDeps,
  account: AuthFile,
  header: Record<string, string>,
  url: string,
  data?: unknown,
): Promise<string> {
  const raw = await hubJson(hub, deps, "api-call", {
    auth_index: account.auth_index,
    method: data === undefined ? "GET" : "POST",
    url,
    header,
    ...(data === undefined ? {} : { data: JSON.stringify(data) }),
  });
  const parsed = ApiResponse.safeParse(raw);
  if (!parsed.success) throw new Error("The hub returned an unexpected API response.");
  const response = parsed.data;
  if (response.status_code < 200 || response.status_code >= 300) {
    throw new Error(`The provider refused the hub request (HTTP ${response.status_code}).`);
  }
  return response.body;
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    throw new Error("The provider returned an invalid response.");
  }
}

const CODEX_HEADER = (account: AuthFile): Record<string, string> => ({
  Authorization: "Bearer $TOKEN$",
  "Content-Type": "application/json",
  "OpenAI-Beta": "codex-1",
  Originator: "Codex Desktop",
  ...(account.id_token?.chatgpt_account_id
    ? { "Chatgpt-Account-Id": account.id_token.chatgpt_account_id }
    : {}),
});

const CLAUDE_HEADER = {
  Authorization: "Bearer $TOKEN$",
  "anthropic-beta": "oauth-2025-04-20",
  "User-Agent": "claude-code/2.1.273",
};

const GROK_HEADER = {
  Authorization: "Bearer $TOKEN$",
  "x-xai-token-auth": "xai-grok-cli",
  "x-grok-client-version": GROK_CLI_VERSION,
  "User-Agent": `grok-cli/${GROK_CLI_VERSION}`,
};

function codexWindows(usage: CodexUsage): ExternalUsageWindow[] {
  const planType = usage.plan_type?.trim().toLowerCase();
  const isMonthlyPlan = planType === "free" || planType === "go";
  const positions = [
    ["primary", usage.rate_limit?.primary_window, isMonthlyPlan ? MONTH_MINS : SESSION_MINS],
    ["secondary", usage.rate_limit?.secondary_window, WEEK_MINS],
  ] as const;
  const windows: ExternalUsageWindow[] = [];
  for (const [id, window, fallbackMins] of positions) {
    if (!window || !Number.isFinite(window.used_percent)) continue;
    const durationMins =
      typeof window.limit_window_seconds === "number"
        ? window.limit_window_seconds / 60
        : fallbackMins;
    const kind = kindForDuration(durationMins);
    const resetsAt = isoFromEpochSeconds(window.reset_at);
    windows.push({
      id,
      kind,
      label: labelForKind(kind),
      usedPercent: clampPercent(window.used_percent),
      windowDurationMins: durationMins,
      ...(resetsAt ? { resetsAt } : {}),
    });
  }
  return windows;
}

async function codexResetCredits(
  hub: CliproxyHub,
  deps: HubDeps,
  account: AuthFile,
): Promise<ExternalResetCredits | undefined> {
  try {
    const raw = await apiCall(hub, deps, account, CODEX_HEADER(account), CREDIT_URL);
    const parsed = CreditList.safeParse(parseJson(raw));
    if (!parsed.success) return undefined;
    const nowMs = deps.now();
    const available = parsed.data.credits
      .filter(
        (credit) =>
          credit.reset_type === "codex_rate_limits" &&
          credit.status === "available" &&
          Date.parse(credit.expires_at) > nowMs,
      )
      .sort((left, right) => Date.parse(left.expires_at) - Date.parse(right.expires_at));
    const first = available[0];
    return {
      availableCount: available.length,
      ...(first
        ? {
            nextCreditId: first.id,
            nextExpiresAt: new Date(Date.parse(first.expires_at)).toISOString(),
          }
        : {}),
    };
  } catch {
    return undefined;
  }
}

function slug(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
}

function claudeWindows(usage: z.infer<typeof ClaudeUsage>): ExternalUsageWindow[] {
  const windows: ExternalUsageWindow[] = [];
  const unscoped = [
    ["five_hour", usage.five_hour, "Session", SESSION_MINS, "session"],
    ["weekly", usage.seven_day, "Weekly", WEEK_MINS, "weekly"],
  ] as const;
  for (const [id, window, label, durationMins, kind] of unscoped) {
    if (!window || typeof window.utilization !== "number") continue;
    const resetsAt = isoFromString(window.resets_at);
    windows.push({
      id,
      kind,
      label,
      usedPercent: clampPercent(window.utilization),
      windowDurationMins: durationMins,
      ...(resetsAt ? { resetsAt } : {}),
    });
  }
  const taken = new Set<string>();
  for (const limit of usage.limits ?? []) {
    if (limit.kind !== "weekly_scoped") continue;
    const model = limit.scope?.model ?? limit.scope?.surface;
    const name = model?.display_name?.trim() || model?.id?.trim();
    if (!name || typeof limit.percent !== "number") continue;
    let id = `weekly_model_${slug(name)}`;
    for (let suffix = 2; taken.has(id); suffix += 1) id = `weekly_model_${slug(name)}_${suffix}`;
    taken.add(id);
    const resetsAt = isoFromString(limit.resets_at);
    windows.push({
      id,
      kind: "weekly",
      label: `Weekly · ${name}`,
      usedPercent: clampPercent(limit.percent),
      windowDurationMins: WEEK_MINS,
      ...(resetsAt ? { resetsAt } : {}),
    });
  }
  const extra = usage.extra_usage;
  if (extra?.is_enabled) {
    const ratio =
      typeof extra.used_credits === "number" &&
      typeof extra.monthly_limit === "number" &&
      extra.monthly_limit > 0
        ? (extra.used_credits / extra.monthly_limit) * 100
        : extra.utilization;
    if (typeof ratio === "number" && Number.isFinite(ratio)) {
      windows.push({
        id: "monthly_spend",
        kind: "monthly",
        label: "Monthly spend",
        usedPercent: clampPercent(ratio),
      });
    }
  }
  return windows;
}

function grokWindows(usage: z.infer<typeof GrokUsage>): ExternalUsageWindow[] {
  const config = usage.config;
  const period = config?.currentPeriod;
  const periodType = (period?.type ?? "").replace(/^USAGE_PERIOD_TYPE_/, "");
  const kind: ExternalUsageWindow["kind"] =
    periodType === "WEEKLY" ? "weekly" : periodType === "MONTHLY" ? "monthly" : "other";
  const start = typeof period?.start === "string" ? Date.parse(period.start) : Number.NaN;
  const end = typeof period?.end === "string" ? Date.parse(period.end) : Number.NaN;
  const durationMins =
    Number.isFinite(start) && Number.isFinite(end) && end > start
      ? Math.round((end - start) / 60_000)
      : undefined;
  let usedPercent = config?.creditUsagePercent;
  if (usedPercent === undefined && (kind === "weekly" || kind === "monthly") && Number.isFinite(start) && start < end) {
    usedPercent = 0;
  }
  if (usedPercent === undefined || !Number.isFinite(usedPercent)) return [];
  const resetsAt = Number.isFinite(end) ? new Date(end).toISOString() : undefined;
  return [
    {
      id: "subscription",
      kind,
      label: kind === "weekly" ? "Weekly" : kind === "monthly" ? "Monthly" : "Subscription",
      usedPercent: clampPercent(usedPercent),
      ...(resetsAt ? { resetsAt } : {}),
      ...(durationMins && durationMins > 0 ? { windowDurationMins: durationMins } : {}),
    },
  ];
}

interface HubProvider {
  readonly provider: "codex" | "claude" | "grok";
  readonly driver: "codex" | "claude" | "grok";
  readonly read: (input: {
    readonly hub: CliproxyHub;
    readonly deps: HubDeps;
    readonly account: AuthFile;
    readonly checkedAt: string;
  }) => Promise<Pick<ExternalUsageAccount, "windows" | "planLabel" | "resetCredits">>;
}

const HUB_PROVIDERS = new Map<string, HubProvider>([
  [
    "codex",
    {
      provider: "codex",
      driver: "codex",
      read: async ({ hub, deps, account }) => {
        const text = await apiCall(hub, deps, account, CODEX_HEADER(account), `${CODEX_BASE}/usage`);
        const parsed = CodexUsage.safeParse(parseJson(text));
        if (!parsed.success) throw new Error("The hub returned an unexpected Codex usage response.");
        const usage = parsed.data;
        const planType =
          usage.plan_type ??
          account.id_token?.plan_type ??
          account.id_token?.chatgpt_plan_type ??
          undefined;
        const resetCredits = await codexResetCredits(hub, deps, account);
        return {
          windows: codexWindows(usage),
          ...(codexPlanLabel(planType) ? { planLabel: codexPlanLabel(planType) } : {}),
          ...(resetCredits ? { resetCredits } : {}),
        };
      },
    },
  ],
  [
    "claude",
    {
      provider: "claude",
      driver: "claude",
      read: async ({ hub, deps, account }) => {
        const text = await apiCall(
          hub,
          deps,
          account,
          CLAUDE_HEADER,
          "https://api.anthropic.com/api/oauth/usage",
        );
        const parsed = ClaudeUsage.safeParse(parseJson(text));
        if (!parsed.success) throw new Error("The hub returned an unexpected Claude usage response.");
        return { windows: claudeWindows(parsed.data), planLabel: "Claude Subscription" };
      },
    },
  ],
  [
    "xai",
    {
      provider: "grok",
      driver: "grok",
      read: async ({ hub, deps, account }) => {
        const text = await apiCall(hub, deps, account, GROK_HEADER, GROK_USAGE_URL);
        const parsed = GrokUsage.safeParse(parseJson(text));
        if (!parsed.success) throw new Error("The hub returned an unexpected Grok usage response.");
        return { windows: grokWindows(parsed.data) };
      },
    },
  ],
  [
    "grok",
    {
      provider: "grok",
      driver: "grok",
      read: async ({ hub, deps, account }) => {
        const text = await apiCall(hub, deps, account, GROK_HEADER, GROK_USAGE_URL);
        const parsed = GrokUsage.safeParse(parseJson(text));
        if (!parsed.success) throw new Error("The hub returned an unexpected Grok usage response.");
        return { windows: grokWindows(parsed.data) };
      },
    },
  ],
]);

function accountIdentity(account: AuthFile): string | undefined {
  const email = account.email?.trim().toLowerCase();
  if (email) return email;
  const workspace = account.id_token?.chatgpt_account_id?.trim();
  return workspace ? `workspace:${workspace}` : undefined;
}

function baseAccount(account: AuthFile, provider: string, driver: string, checkedAt: string) {
  const email = account.email?.trim() || undefined;
  const workspaceId = account.id_token?.chatgpt_account_id?.trim() || undefined;
  const identity = accountIdentity(account);
  return {
    id: account.id,
    provider,
    driver,
    ...(email ? { email } : {}),
    ...(workspaceId ? { workspaceId } : {}),
    ...(identity ? { accountIdentity: identity } : {}),
    checkedAt,
  };
}

/** Lists one provider's enabled hub accounts without reading their quotas. */
export async function listHubTargets(
  hub: CliproxyHub,
  deps: HubDeps,
  provider: HubProviderKind,
): Promise<HubTarget[]> {
  const files = await authFiles(hub, deps);
  return files.flatMap((account) => {
    const entry = HUB_PROVIDERS.get(account.provider);
    if (!entry || entry.provider !== provider || account.disabled) return [];
    const checkedAt = new Date(deps.now()).toISOString();
    const base = baseAccount(account, entry.provider, entry.driver, checkedAt);
    return [
      {
        ...base,
        label: account.email?.trim() || account.id.replace(/\.json$/i, ""),
      },
    ];
  });
}

/** Reads one hub account's quota, for a Paseo usage source fetch. */
export async function readHubTarget(
  hub: CliproxyHub,
  deps: HubDeps,
  provider: HubProviderKind,
  accountId: string,
): Promise<ExternalUsageAccount> {
  const checkedAt = new Date(deps.now()).toISOString();
  const files = await authFiles(hub, deps);
  const account = files.find((entry) => {
    const mapped = HUB_PROVIDERS.get(entry.provider);
    return entry.id === accountId && !entry.disabled && mapped?.provider === provider;
  });
  if (!account) throw new Error("The hub account is missing or disabled.");
  const entry = HUB_PROVIDERS.get(account.provider)!;
  const base = baseAccount(account, entry.provider, entry.driver, checkedAt);
  try {
    const reading = await entry.read({ hub, deps, account, checkedAt });
    const models = await routedModels(hub, account, deps);
    return {
      ...base,
      status: "available",
      ...reading,
      ...(models ? { models } : {}),
    };
  } catch (error) {
    return {
      ...base,
      status: "unavailable",
      windows: [],
      error: error instanceof Error ? error.message : "The hub could not read this account's usage.",
    };
  }
}

export async function readHubAccounts(
  hub: CliproxyHub,
  deps: HubDeps,
  allowed?: ReadonlySet<string>,
): Promise<HubReadResult> {
  const checkedAt = new Date(deps.now()).toISOString();
  const files = await authFiles(hub, deps);
  const unreadProviders = [
    ...new Set(
      files.flatMap((account) =>
        account.disabled || HUB_PROVIDERS.has(account.provider) || !account.provider.trim()
          ? []
          : [account.provider.trim()],
      ),
    ),
  ].sort();
  const readable = files.flatMap((account) => {
    const provider = HUB_PROVIDERS.get(account.provider);
    return provider && !account.disabled && (allowed === undefined || allowed.has(provider.provider))
      ? [{ account, provider }]
      : [];
  });
  const accounts = await Promise.all(
    readable.map(async ({ account, provider }): Promise<ExternalUsageAccount> => {
      const base = baseAccount(account, provider.provider, provider.driver, checkedAt);
      try {
        const reading = await provider.read({ hub, deps, account, checkedAt });
        const models = await routedModels(hub, account, deps);
        return {
          ...base,
          status: "available",
          ...reading,
          ...(models ? { models } : {}),
        };
      } catch (error) {
        return {
          ...base,
          status: "unavailable",
          windows: [],
          error: error instanceof Error ? error.message : "The hub could not read this account's usage.",
        };
      }
    }),
  );
  return { accounts, unreadProviders };
}

const CREDIT_REDEEM_NAMESPACE = new Uint8Array([
  0x6f, 0x1c, 0x2a, 0x9e, 0x2d, 0x4b, 0x4c, 0x1e, 0x9a, 0x7f, 0x3b, 0x8d, 0x5e, 0x0c, 0x1a, 0x42,
]);

// UUIDv5 per account and credit also deduplicates retries across environments.
export function creditRedeemRequestId(accountId: string, creditId: string): string {
  const name = Buffer.from(`${accountId}:${creditId}`, "utf8");
  const input = Buffer.concat([Buffer.from(CREDIT_REDEEM_NAMESPACE), name]);
  const bytes = createHash("sha1").update(input).digest().subarray(0, 16);
  bytes[6] = (bytes[6]! & 0x0f) | 0x50;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = bytes.toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

const CONSUME_OUTCOMES: Record<
  z.infer<typeof ConsumeResponse>["code"],
  ResetCreditOutcome
> = {
  reset: "reset",
  nothing_to_reset: "nothingToReset",
  no_credit: "noCredit",
  already_redeemed: "alreadyRedeemed",
};

export async function consumeHubResetCredit(
  hub: CliproxyHub,
  accountId: string,
  creditId: string,
  deps: HubDeps,
): Promise<ResetCreditOutcome> {
  const account = (await authFiles(hub, deps)).find((entry) => entry.id === accountId);
  if (!account || account.disabled || account.provider !== "codex") {
    throw new Error("The Codex hub account is missing or disabled.");
  }
  let raw: string;
  try {
    raw = await apiCall(
      hub,
      deps,
      account,
      CODEX_HEADER(account),
      `${CREDIT_URL}/consume`,
      {
        redeem_request_id: creditRedeemRequestId(
          account.id_token?.chatgpt_account_id ?? account.id,
          creditId,
        ),
        credit_id: creditId,
      },
    );
  } catch (error) {
    if (error instanceof Error && error.message.startsWith("The provider refused")) throw error;
    throw new Error("The hub returned an unexpected reset-credit response.");
  }
  const parsed = ConsumeResponse.safeParse(parseJson(raw));
  if (!parsed.success) throw new Error("The hub returned an unexpected reset-credit response.");
  const outcome = CONSUME_OUTCOMES[parsed.data.code];
  if (outcome === "reset" || outcome === "alreadyRedeemed") {
    try {
      await hubJson(hub, deps, "reset-quota", { auth_index: account.auth_index });
    } catch (error) {
      console.warn(
        "Credit redeemed, but the hub cooldown could not be cleared. Routing may resume after its cooldown expires.",
        error instanceof Error ? error.message : error,
      );
    }
  }
  return outcome;
}
