// Ported from T3 Code (MIT, Copyright (c) 2026 T3 Tools Inc.):
// apps/server/src/provider/claudeResetCredits.ts (reading and redeeming Claude's banked resets).
import { createHash } from "node:crypto";
import * as NodePath from "node:path";
import { z } from "zod";

import {
  RESET_CREDITS_FRESH_MS as FRESH_MS,
  type AccountResetCredits,
  type ResetCreditOption,
  type ResetCreditOutcome,
} from "../../shared/contracts/resetCredits.js";

const API_BASE = "https://api.anthropic.com";
const PROGRAM = "cedar_ember";
const GRANT_ID = /^[a-z0-9_-]{1,40}$/;
const REQUEST_ID = /^[A-Za-z0-9_-]{1,64}$/;
const COMPLETE_TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;
const READ_TIMEOUT_MS = 10_000;
const CLAIM_TIMEOUT_MS = 25_000;
const ERROR_RETRY_MS = 30_000;
const RATE_LIMIT_RETRY_MS = 60_000;
export const CLAUDE_LOGIN_CONCURRENCY = 3;

const Credentials = z.object({
  claudeAiOauth: z
    .object({
      accessToken: z.string().optional(),
      expiresAt: z.number().optional(),
      subscriptionType: z.string().nullish(),
      rateLimitTier: z.string().nullish(),
    })
    .optional(),
});
const AccountConfig = z.object({
  oauthAccount: z
    .object({
      organizationUuid: z.string().optional(),
      emailAddress: z.string().optional(),
      organizationType: z.string().nullish(),
      organizationRateLimitTier: z.string().nullish(),
      userRateLimitTier: z.string().nullish(),
    })
    .optional(),
});
const Grant = z.object({
  id: z.string().regex(GRANT_ID),
  resets_left: z.number().int().nonnegative(),
  ends_at: z.string().nullable().optional(),
  paused: z.boolean().optional(),
  usable_now: z.boolean().optional(),
  clears: z.array(z.unknown()).optional(),
  type: z.unknown().optional(),
  gives_back_weekly: z.boolean().optional(),
});
type Grant = z.infer<typeof Grant>;
const CedarEmber = z.object({
  eligible: z.boolean(),
  grants: z.array(z.unknown()).optional(),
  next_grant_id: z.string().nullable().optional(),
});
const UsageResponse = z.object({ cedar_ember: z.unknown().optional() }).passthrough();
const ClaimResponse = z.object({ result: z.string() });

const FAILURES = {
  malformedCredit: "Claude returned a malformed reset credit.",
  signedOut: "Sign in to Claude again to redeem resets.",
  rateLimited: "Claude is rate limiting resets. Try again soon.",
  coolingDown: "Claude resets are cooling down. Try again later.",
  unconfirmed:
    "Claude could not confirm the reset. If you are still limited in a moment, try again.",
  requestFailed: "Claude could not redeem the reset.",
} as const;

// Claude Code's own grouping: a grant that gives back weekly usage is a Fable reset, else its
// declared type, else what it clears.
const RESET_KINDS = {
  session: { label: "5-hour reset", description: "Refills your 5-hour limit." },
  weekly: { label: "Weekly reset", description: "Refills your weekly limit." },
  fable: {
    label: "Fable reset",
    description:
      "Refills your Fable allowance and gives back what Fable used on your weekly limit. It doesn't reset your whole week.",
  },
  full: { label: "Full reset", description: "Refills your 5-hour and weekly limits." },
} as const;
type ResetKind = keyof typeof RESET_KINDS;

const DECLARED_KINDS: readonly unknown[] = ["session", "weekly", "full"];

/** Only the 5-hour limit is a 5-hour reset, only others a weekly one, both (or neither) a full one. */
function kindFromClears(clears: readonly unknown[]): ResetKind {
  const session = clears.includes("five_hour");
  const other = clears.some((limit) => limit !== "five_hour");
  if (session === other) return "full";
  return session ? "session" : "weekly";
}

function grantKind(grant: Grant): ResetKind {
  if (grant.gives_back_weekly) return "fable";
  if (DECLARED_KINDS.includes(grant.type)) return grant.type as ResetKind;
  return kindFromClears(grant.clears ?? []);
}

/** A complete, real, future timestamp: "2027-02-30" rolls over in Date.parse, so check the day. */
function isFutureTimestamp(value: string, nowMs: number): boolean {
  if (!COMPLETE_TIMESTAMP.test(value)) return false;
  const [year, month, day] = value.slice(0, 10).split("-").map(Number) as [number, number, number];
  return Date.parse(value) > nowMs && Date.UTC(year, month - 1, day) <= Date.UTC(year, month, 0);
}

function isLive(grant: Grant, nowMs: number): boolean {
  if (grant.paused || !grant.usable_now) return false;
  return grant.ends_at == null || isFutureTimestamp(grant.ends_at, nowMs);
}

function option(kind: ResetKind, grants: readonly Grant[]): ResetCreditOption {
  const target = grants[0]!;
  return {
    creditId: target.id,
    ...RESET_KINDS[kind],
    availableCount: grants.reduce((sum, grant) => sum + grant.resets_left, 0),
    ...(target.ends_at ? { expiresAt: new Date(target.ends_at).toISOString() } : {}),
  };
}

/** Claude's `cedar_ember` block as the resets left per kind; undefined when the account has none. */
export function claudeResetCredits(
  block: unknown,
  nowMs: number,
): Pick<AccountResetCredits, "availableCount" | "options"> | undefined {
  const parsed = CedarEmber.safeParse(block);
  if (!parsed.success || !parsed.data.eligible) return undefined;
  const live = liveGrants(parsed.data.grants ?? [], nowMs);
  // Claude redeems through its next grant; without a usable one nothing can be redeemed.
  if (!live.some((grant) => grant.id === parsed.data.next_grant_id))
    return { availableCount: 0, options: [] };
  return {
    availableCount: live.reduce((sum, grant) => sum + grant.resets_left, 0),
    options: optionsByKind(live),
  };
}

function liveGrants(raw: readonly unknown[], nowMs: number): Grant[] {
  return raw.flatMap((entry) => {
    const grant = Grant.safeParse(entry);
    return grant.success && isLive(grant.data, nowMs) ? [grant.data] : [];
  });
}

/** One option per kind of reset, in Claude Code's order, redeeming that kind's first grant. */
function optionsByKind(live: readonly Grant[]): ResetCreditOption[] {
  const byKind = new Map<ResetKind, Grant[]>();
  for (const grant of live.filter((candidate) => candidate.resets_left > 0)) {
    const kind = grantKind(grant);
    byKind.set(kind, [...(byKind.get(kind) ?? []), grant]);
  }
  return (Object.keys(RESET_KINDS) as ResetKind[]).flatMap((kind) => {
    const grants = byKind.get(kind);
    return grants ? [option(kind, grants)] : [];
  });
}

export interface ClaudeLogin {
  readonly configDir: string;
  readonly accountConfigPath: string;
  /** `configDir` as a message names it, with `~` for the home directory; null for the default one. */
  readonly shownDir: string | null;
}

/**
 * The login kept in each Claude home. The default home keeps its account file beside it, as the
 * CLI does; every other directory keeps it inside.
 */
export function claudeLogins(home: string, claudeHomes: readonly string[]): ClaudeLogin[] {
  const defaultDir = NodePath.join(home, ".claude");
  const fromHome = (dir: string) => {
    const below = NodePath.relative(home, dir);
    const inside = below && !below.startsWith("..") && !NodePath.isAbsolute(below);
    return inside ? NodePath.join("~", below) : dir;
  };
  return claudeHomes.map((configDir) => {
    const isDefault = configDir === defaultDir;
    return {
      configDir,
      accountConfigPath: NodePath.join(isDefault ? home : configDir, ".claude.json"),
      shownDir: isDefault ? null : fromHome(configDir),
    };
  });
}

export interface ClaudeDeps {
  readonly platform: NodeJS.Platform;
  readonly now: () => number;
  /** The installed CLI's version, sent in the user agent as Claude Code does. */
  readonly version: () => Promise<string>;
  /** A file's text, or null when it does not exist. */
  readonly readText: (path: string) => Promise<string | null>;
  /** A macOS keychain item's password, or null when it is missing or cannot be read. */
  readonly readKeychain: (service: string) => Promise<string | null>;
  readonly fetch: (url: string, init?: RequestInit) => Promise<Response>;
}

async function readJson<Schema extends z.ZodType>(deps: ClaudeDeps, schema: Schema, path: string) {
  const text = await deps.readText(path);
  return text === null ? undefined : schema.parse(JSON.parse(text));
}

/** Claude Code's keychain item for a config directory other than the default one. */
function keychainService(configDir: string): string {
  const hash = createHash("sha256").update(configDir).digest("hex").slice(0, 8);
  return `Claude Code-credentials-${hash}`;
}

async function keychainCredentials(deps: ClaudeDeps, configDir: string) {
  const text = await deps.readKeychain(keychainService(configDir));
  if (text === null) return undefined;
  try {
    return Credentials.parse(JSON.parse(text));
  } catch {
    return undefined;
  }
}

/**
 * Claude Code on macOS keeps the login in the keychain and stops updating `.credentials.json`, so
 * the file only stands in for a missing or unreadable item.
 */
async function storedCredentials(deps: ClaudeDeps, configDir: string) {
  const item = deps.platform === "darwin" ? await keychainCredentials(deps, configDir) : undefined;
  return item ?? readJson(deps, Credentials, NodePath.join(configDir, ".credentials.json"));
}

/** The default macOS home's keychain item is left alone, so that login is not read. */
async function oauthLogin(deps: ClaudeDeps, login: ClaudeLogin) {
  if (deps.platform === "darwin" && login.shownDir === null) return undefined;
  const oauth = (await storedCredentials(deps, login.configDir))?.claudeAiOauth;
  const token = oauth?.accessToken?.trim();
  if (!oauth || !token) return undefined;
  const { expiresAt } = oauth;
  const expiredAt = expiresAt !== undefined && expiresAt <= deps.now() ? expiresAt : null;
  const subscription = { type: oauth.subscriptionType, tier: oauth.rateLimitTier };
  return { token, expiredAt, subscription };
}

/** This tsconfig's lib predates `AbortSignal.timeout`. */
function timeoutSignal(ms: number): AbortSignal {
  const controller = new AbortController();
  setTimeout(() => controller.abort(), ms).unref();
  return controller.signal;
}

async function claudeHeaders(deps: ClaudeDeps, token: string): Promise<Record<string, string>> {
  return {
    authorization: `Bearer ${token}`,
    "anthropic-beta": "oauth-2025-04-20",
    "user-agent": `claude-cli/${await deps.version()} (external, cli)`,
  };
}

export interface UsageAnswer {
  readonly body: z.infer<typeof UsageResponse>;
  readonly fetchedAt: string;
}

/** A login's usage. A failed or skipped read keeps the account's last good answer. */
export type ClaudeUsage = {
  readonly email: string | null;
  readonly subscription: { readonly type?: string | null; readonly tier?: string | null };
} & (
  | { readonly failure: null; readonly answer: UsageAnswer }
  | { readonly failure: Error; readonly answer: UsageAnswer | null }
  | {
      readonly failure: "expired";
      readonly expiredAt: number;
      readonly answer: UsageAnswer | null;
    }
);

async function requestUsage(deps: ClaudeDeps, token: string): Promise<UsageAnswer> {
  const response = await deps.fetch(`${API_BASE}/api/oauth/usage?cedar_ember=1&skip_spend=1`, {
    headers: await claudeHeaders(deps, token),
    signal: timeoutSignal(READ_TIMEOUT_MS),
  });
  if (!response.ok) throw new Error(`Claude usage API returned ${response.status}`);
  const body = UsageResponse.parse(await response.json());
  return { body, fetchedAt: new Date(deps.now()).toISOString() };
}

function normalizeOrgSubscriptionType(organizationType: string | null | undefined): string | null {
  const raw = organizationType?.trim().toLowerCase();
  if (!raw) return null;
  const stripped = raw.replace(/^claude_/, "");
  return stripped.length > 0 ? stripped : null;
}

async function accountProfile(deps: ClaudeDeps, login: ClaudeLogin) {
  const account = (await readJson(deps, AccountConfig, login.accountConfigPath))?.oauthAccount;
  return {
    email: account?.emailAddress?.trim() || null,
    organizationType: normalizeOrgSubscriptionType(account?.organizationType),
    rateLimitTier:
      account?.userRateLimitTier?.trim() || account?.organizationRateLimitTier?.trim() || null,
  };
}

async function answerOf(usage: Promise<ClaudeUsage> | undefined) {
  return (await usage)?.answer ?? null;
}

async function requestKeepingLast(
  deps: ClaudeDeps,
  token: string,
  account: Pick<ClaudeUsage, "email" | "subscription">,
  last: Promise<ClaudeUsage> | undefined,
): Promise<ClaudeUsage> {
  try {
    return { ...account, failure: null, answer: await requestUsage(deps, token) };
  } catch (error) {
    const failure = error instanceof Error ? error : new Error(String(error));
    return { ...account, failure, answer: await answerOf(last) };
  }
}

export async function mapWithConcurrency<Input, Output>(
  items: readonly Input[],
  limit: number,
  worker: (item: Input, index: number) => Promise<Output>,
): Promise<Output[]> {
  if (items.length === 0) return [];
  const results = new Array<Output>(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const index = next++;
      results[index] = await worker(items[index]!, index);
    }
  });
  await Promise.all(workers);
  return results;
}

interface CachedClaudeUsage {
  at: number;
  retryAfterMs: number;
  readonly email: string | null;
  readonly usage: Promise<ClaudeUsage>;
}

function failureRetryMs(error: Error): number {
  return /\b429\b|rate.?limit/i.test(error.message) ? RATE_LIMIT_RETRY_MS : ERROR_RETRY_MS;
}

/** Asks Claude once per login per freshness window, however many readers want the answer. */
export function claudeUsageReader(deps: ClaudeDeps) {
  const requests = new Map<string, CachedClaudeUsage>();

  /** Undefined when this daemon has no readable login in that home. */
  async function read(login: ClaudeLogin): Promise<ClaudeUsage | undefined> {
    const signedIn = await oauthLogin(deps, login);
    if (!signedIn) return undefined;
    const profile = await accountProfile(deps, login);
    const email = profile.email;
    // No await between this lookup and the `set`, so concurrent reads share one request.
    const cached = requests.get(login.configDir);
    const last = cached?.email === email ? cached : undefined;
    // `.credentials.json` can retain stale sign-in subscription metadata after a plan upgrade,
    // whereas `.claude.json`'s `oauthAccount` is refreshed by Claude Code's profile fetch.
    const subscription = {
      type: profile.organizationType ?? signedIn.subscription.type,
      tier: profile.rateLimitTier ?? signedIn.subscription.tier,
    };
    const account = { email, subscription };
    const { expiredAt } = signedIn;
    if (expiredAt !== null) {
      return { ...account, failure: "expired", expiredAt, answer: await answerOf(last?.usage) };
    }
    if (last && deps.now() - last.at < last.retryAfterMs) return last.usage;
    const usage = requestKeepingLast(deps, signedIn.token, account, last?.usage);
    const entry: CachedClaudeUsage = {
      at: deps.now(),
      retryAfterMs: FRESH_MS,
      email,
      usage,
    };
    void usage.then((settled) => {
      if (requests.get(login.configDir) !== entry) return;
      entry.at = deps.now();
      entry.retryAfterMs =
        settled.failure instanceof Error ? failureRetryMs(settled.failure) : FRESH_MS;
    });
    requests.set(login.configDir, entry);
    return usage;
  }

  /** The next read asks again, e.g. after a reset refilled a limit. */
  function expire(): void {
    for (const request of requests.values()) request.at = -Infinity;
  }

  return { platform: deps.platform, now: deps.now, read, expire };
}
export type ClaudeUsageReader = ReturnType<typeof claudeUsageReader>;

/** The signed-in account's banked resets; undefined when this daemon has no readable login. */
export async function readClaudeResetCredits(
  login: ClaudeLogin,
  usage: ClaudeUsageReader,
): Promise<AccountResetCredits | undefined> {
  const read = await usage.read(login);
  if (!read || read.failure === "expired") return undefined;
  if (read.failure) throw read.failure;
  const credits = claudeResetCredits(read.answer.body.cedar_ember, usage.now());
  return credits && { provider: "claude", email: read.email, ...credits };
}

/** Each login's banked resets alongside per-login errors so one failing account never hides others. */
export async function readClaudeAccountsWithErrors(
  logins: readonly ClaudeLogin[],
  usage: ClaudeUsageReader,
): Promise<{ readonly accounts: AccountResetCredits[]; readonly errors: string[] }> {
  const results = await mapWithConcurrency(logins, CLAUDE_LOGIN_CONCURRENCY, async (login) => {
    try {
      return { ok: true as const, entry: await readClaudeResetCredits(login, usage) };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return { ok: false as const, error: message };
    }
  });
  const seen = new Set<string>();
  const accounts: AccountResetCredits[] = [];
  const errors: string[] = [];
  for (const result of results) {
    if (!result.ok) {
      if (!errors.includes(result.error)) errors.push(result.error);
      continue;
    }
    if (!result.entry) continue;
    const key = result.entry.email?.toLowerCase() ?? `login-${seen.size}`;
    if (seen.has(key)) continue;
    seen.add(key);
    accounts.push(result.entry);
  }
  return { accounts, errors };
}

/** Each login's banked resets, one entry per account: two directories signed in as one account count once. */
export async function readClaudeAccounts(
  logins: readonly ClaudeLogin[],
  usage: ClaudeUsageReader,
): Promise<AccountResetCredits[]> {
  const { accounts, errors } = await readClaudeAccountsWithErrors(logins, usage);
  if (accounts.length === 0 && errors.length > 0) throw new Error(errors[0]);
  return accounts;
}

const CLAIM_OUTCOMES: Partial<Record<string, ResetCreditOutcome>> = {
  reset: "reset",
  not_limited: "nothingToReset",
  already_used: "alreadyRedeemed",
  ineligible: "noCredit",
};

function claimFailure(response: Response): keyof typeof FAILURES | null {
  if (response.status === 429) return "rateLimited";
  if (response.status === 401 || response.status === 403) return "signedOut";
  return response.ok ? null : "requestFailed";
}

function claimOutcome(result: string): ResetCreditOutcome {
  if (result === "cooldown") throw new Error(FAILURES.coolingDown);
  // An unconfirmed claim keeps its request ID, so a retry addresses the same claim.
  if (result === "unavailable") throw new Error(FAILURES.unconfirmed);
  const outcome = CLAIM_OUTCOMES[result];
  if (!outcome) throw new Error(FAILURES.requestFailed);
  return outcome;
}

async function claimLogin(login: ClaudeLogin, deps: ClaudeDeps) {
  const signedIn = await oauthLogin(deps, login);
  const account = (await readJson(deps, AccountConfig, login.accountConfigPath))?.oauthAccount;
  const organization = account?.organizationUuid?.trim();
  if (!signedIn || signedIn.expiredAt !== null || !organization)
    throw new Error(FAILURES.signedOut);
  return { token: signedIn.token, organization };
}

/** Redeems one grant. `requestId` is the claim's idempotency key. */
export async function redeemClaudeResetCredit(
  login: ClaudeLogin,
  deps: ClaudeDeps,
  input: { readonly grantId: string; readonly requestId: string },
): Promise<ResetCreditOutcome> {
  if (!GRANT_ID.test(input.grantId) || !REQUEST_ID.test(input.requestId))
    throw new Error(FAILURES.malformedCredit);
  const { token, organization } = await claimLogin(login, deps);
  const response = await deps.fetch(
    `${API_BASE}/api/organizations/${encodeURIComponent(organization)}/reset_rate_limits`,
    {
      method: "POST",
      headers: { ...(await claudeHeaders(deps, token)), "content-type": "application/json" },
      body: JSON.stringify({
        program: PROGRAM,
        grant_id: input.grantId,
        request_id: input.requestId,
      }),
      signal: timeoutSignal(CLAIM_TIMEOUT_MS),
    },
  );
  const failure = claimFailure(response);
  if (failure) throw new Error(FAILURES[failure]);
  const body = ClaimResponse.safeParse(await response.json().catch(() => null));
  if (!body.success) throw new Error(FAILURES.requestFailed);
  return claimOutcome(body.data.result);
}

const sameEmail = (left: string | null, right: string) =>
  left?.toLowerCase() === right.toLowerCase();

async function loginOwning(
  logins: readonly ClaudeLogin[],
  deps: ClaudeDeps,
  email: string | null,
): Promise<ClaudeLogin | undefined> {
  if (email === null) return logins.length === 1 ? logins[0] : undefined;
  for (const login of logins) {
    const account = (await readJson(deps, AccountConfig, login.accountConfigPath))?.oauthAccount;
    if (sameEmail(account?.emailAddress?.trim() || null, email)) return login;
  }
  return undefined;
}

/**
 * Redeems with the login of the account named by `email`, so a credit is only ever spent from the
 * account the user chose. A login without an email can only be chosen when it is the only login.
 */
export async function redeemClaudeResetCreditFor(
  logins: readonly ClaudeLogin[],
  deps: ClaudeDeps,
  input: { readonly email: string | null; readonly grantId: string; readonly requestId: string },
): Promise<ResetCreditOutcome> {
  const owner = await loginOwning(logins, deps, input.email);
  if (!owner) throw new Error(FAILURES.signedOut);
  return redeemClaudeResetCredit(owner, deps, input);
}
