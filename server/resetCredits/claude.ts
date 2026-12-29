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
  notListed: "Nothing was spent: refresh the reset credits and try again.",
  loginChanged:
    "Nothing was spent: the Claude login changed since its resets were listed. Refresh and try again.",
} as const;
const UNREADABLE = "Could not read the resets of a Claude login. See the daemon log.";

/** Safe to show a client. Any other error may quote a path or a credentials file. */
export class ClaudeError extends Error {}

const errorCode = (error: unknown) =>
  error instanceof Error ? ((error as NodeJS.ErrnoException).code ?? error.name) : "unknown";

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
  if (!response.ok) throw new ClaudeError(`Claude usage API returned ${response.status}`);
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
    organization: account?.organizationUuid?.trim() || null,
    organizationType: normalizeOrgSubscriptionType(account?.organizationType),
    rateLimitTier:
      account?.userRateLimitTier?.trim() || account?.organizationRateLimitTier?.trim() || null,
  };
}

/** The token and organization each usage answer was fetched with. */
const answerSources = new WeakMap<
  UsageAnswer,
  { readonly token: string; readonly organization: string | null }
>();

async function answerOf(usage: Promise<ClaudeUsage> | undefined) {
  return (await usage)?.answer ?? null;
}

async function requestKeepingLast(
  deps: ClaudeDeps,
  source: { readonly token: string; readonly organization: string | null },
  account: Pick<ClaudeUsage, "email" | "subscription">,
  last: Promise<ClaudeUsage> | undefined,
): Promise<ClaudeUsage> {
  try {
    const answer = await requestUsage(deps, source.token);
    answerSources.set(answer, source);
    return { ...account, failure: null, answer };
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
  readonly organization: string | null;
  readonly token: string;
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
    const { email, organization } = profile;
    // No await between this lookup and the `set`, so concurrent reads share one request.
    const cached = requests.get(login.configDir);
    const last =
      cached?.email === email && cached.organization === organization ? cached : undefined;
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
    const { token } = signedIn;
    if (last?.token === token && deps.now() - last.at < last.retryAfterMs) return last.usage;
    const usage = requestKeepingLast(deps, { token, organization }, account, last?.usage);
    const entry: CachedClaudeUsage = {
      at: deps.now(),
      retryAfterMs: FRESH_MS,
      email,
      organization,
      token,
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

/** The login, organization and grants behind one listed entry: all a redemption may use. */
export interface ClaudeListing {
  readonly login: ClaudeLogin;
  readonly email: string | null;
  readonly organization: string;
  readonly token: string;
  readonly grantIds: readonly string[];
}

/** A login's resets as last answered; `current` is false when this read failed. */
interface LoginCredits {
  readonly login: ClaudeLogin;
  readonly email: string | null;
  readonly source: { readonly token: string; readonly organization: string | null };
  readonly current: boolean;
  readonly credits: Pick<AccountResetCredits, "availableCount" | "options">;
}

async function loginCredits(
  login: ClaudeLogin,
  usage: ClaudeUsageReader,
  log: (message: string) => void,
): Promise<{ readonly found?: LoginCredits; readonly error?: string }> {
  const failed = (cause: unknown) => {
    if (cause instanceof ClaudeError) return cause.message;
    log(`Reading the Claude login in ${login.configDir} failed: ${errorCode(cause)}`);
    return UNREADABLE;
  };
  try {
    const read = await usage.read(login);
    if (!read) return {};
    const error =
      read.failure instanceof Error ? { error: failed(read.failure) } : ({} as const);
    const source = read.answer && answerSources.get(read.answer);
    const credits =
      read.answer && claudeResetCredits(read.answer.body.cedar_ember, usage.now());
    if (!source || !credits) return error;
    const current = read.failure === null;
    return { ...error, found: { login, email: read.email, source, current, credits } };
  } catch (cause) {
    return { error: failed(cause) };
  }
}

/** Entries by email, in login order; a login without an email stays on its own. */
function byEmail(found: readonly LoginCredits[]): Map<string, LoginCredits[]> {
  const groups = new Map<string, LoginCredits[]>();
  for (const entry of found) {
    const key = entry.email?.toLowerCase() ?? `\0${entry.login.configDir}`;
    groups.set(key, [...(groups.get(key) ?? []), entry]);
  }
  return groups;
}

function listing(entry: LoginCredits): ClaudeListing | undefined {
  const { login, email, source, credits } = entry;
  const { organization, token } = source;
  if (!organization) return undefined;
  const grantIds = credits.options.flatMap((option) => option.creditId ?? []);
  return { login, email, organization, token, grantIds };
}

/**
 * Each login's banked resets alongside per-login errors so one failing account never hides others.
 * One entry per email; none when its resets sit in several organizations, since the email is all a
 * client can name. `listings` is keyed by lowercase email, null for the only login without one.
 */
export async function readClaudeAccountsWithErrors(
  logins: readonly ClaudeLogin[],
  usage: ClaudeUsageReader,
  log: (message: string) => void = console.warn,
) {
  const results = await mapWithConcurrency(logins, CLAUDE_LOGIN_CONCURRENCY, (login) =>
    loginCredits(login, usage, log),
  );
  const accounts: AccountResetCredits[] = [];
  const notices: string[] = [];
  const listings = new Map<string | null, ClaudeListing>();
  const errors = [...new Set(results.flatMap((result) => result.error ?? []))];
  for (const group of byEmail(results.flatMap((result) => result.found ?? [])).values()) {
    const readable = group.filter((entry) => entry.current);
    const chosen = readable.find((entry) => entry.credits.availableCount > 0) ?? readable[0];
    if (!chosen) continue;
    const spendable = group.filter((entry) => entry.credits.availableCount > 0);
    if (new Set(spendable.map((entry) => entry.source.organization)).size > 1) {
      notices.push(
        `Resets for ${chosen.email ?? "a Claude login"} are unavailable: more than one Claude organization with that email has them.`,
      );
      continue;
    }
    accounts.push({ provider: "claude", email: chosen.email, ...chosen.credits });
    const listed = listing(chosen);
    const key = chosen.email?.toLowerCase() ?? (logins.length === 1 ? null : undefined);
    if (listed && key !== undefined) listings.set(key, listed);
  }
  return { accounts, errors, notices, listings };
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
  if (result === "cooldown") throw new ClaudeError(FAILURES.coolingDown);
  // An unconfirmed claim keeps its request ID, so a retry addresses the same claim.
  if (result === "unavailable") throw new ClaudeError(FAILURES.unconfirmed);
  const outcome = CLAIM_OUTCOMES[result];
  if (!outcome) throw new ClaudeError(FAILURES.requestFailed);
  return outcome;
}

async function claimLogin(login: ClaudeLogin, deps: ClaudeDeps) {
  const signedIn = await oauthLogin(deps, login);
  const account = (await readJson(deps, AccountConfig, login.accountConfigPath))?.oauthAccount;
  const organization = account?.organizationUuid?.trim();
  if (!signedIn || signedIn.expiredAt !== null || !organization)
    throw new ClaudeError(FAILURES.signedOut);
  const email = account?.emailAddress?.trim() || null;
  return { token: signedIn.token, organization, email };
}

const sameEmail = (left: string | null, right: string | null) =>
  left?.toLowerCase() === right?.toLowerCase();

/**
 * Redeems one grant. `requestId` is the claim's idempotency key. With `listed`, the login must
 * still hold the token, organization and email the grant was listed with.
 */
export async function redeemClaudeResetCredit(
  login: ClaudeLogin,
  deps: ClaudeDeps,
  input: { readonly grantId: string; readonly requestId: string },
  listed?: ClaudeListing,
): Promise<ResetCreditOutcome> {
  if (!GRANT_ID.test(input.grantId) || !REQUEST_ID.test(input.requestId))
    throw new ClaudeError(FAILURES.malformedCredit);
  const { token, organization, email } = await claimLogin(login, deps);
  if (
    listed &&
    (token !== listed.token ||
      organization !== listed.organization ||
      !sameEmail(email, listed.email))
  )
    throw new ClaudeError(FAILURES.loginChanged);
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
  ).catch(() => {
    // The claim may have reached Claude.
    throw new ClaudeError(FAILURES.unconfirmed);
  });
  const failure = claimFailure(response);
  if (failure) throw new ClaudeError(FAILURES[failure]);
  const body = ClaimResponse.safeParse(await response.json().catch(() => null));
  if (!body.success) throw new ClaudeError(FAILURES.requestFailed);
  return claimOutcome(body.data.result);
}

/** Redeems the grant listed for `email`, with the login it was listed from, or nothing. */
export async function redeemListedClaudeResetCredit(
  listings: ReadonlyMap<string | null, ClaudeListing>,
  logins: readonly ClaudeLogin[],
  deps: ClaudeDeps,
  input: { readonly email: string | null; readonly grantId: string; readonly requestId: string },
): Promise<ResetCreditOutcome> {
  const listed = listings.get(input.email?.toLowerCase() ?? null);
  if (!listed?.grantIds.includes(input.grantId)) throw new ClaudeError(FAILURES.notListed);
  if (!logins.some((login) => login.configDir === listed.login.configDir))
    throw new ClaudeError(FAILURES.loginChanged);
  return redeemClaudeResetCredit(listed.login, deps, input, listed);
}

/** The error to send a client for a failed redemption. */
export function claudeRedemptionError(cause: unknown, log: (message: string) => void): Error {
  if (cause instanceof ClaudeError) return cause;
  log(`Redeeming a Claude reset failed: ${errorCode(cause)}`);
  return new ClaudeError(FAILURES.requestFailed);
}
