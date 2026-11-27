// Ported from T3 Code (MIT, Copyright (c) 2026 T3 Tools Inc.):
// apps/server/src/provider/claudeResetCredits.ts (reading and redeeming Claude's banked resets).
import * as NodePath from "node:path";
import { z } from "zod";

import type {
  AccountResetCredits,
  ResetCreditOption,
  ResetCreditOutcome,
} from "../../shared/resetCredits.js";

const API_BASE = "https://api.anthropic.com";
const PROGRAM = "cedar_ember";
const GRANT_ID = /^[a-z0-9_-]{1,40}$/;
const REQUEST_ID = /^[A-Za-z0-9_-]{1,64}$/;
const COMPLETE_TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;
const READ_TIMEOUT_MS = 10_000;
const CLAIM_TIMEOUT_MS = 25_000;

const Credentials = z.object({
  claudeAiOauth: z
    .object({ accessToken: z.string().optional(), expiresAt: z.number().optional() })
    .optional(),
});
const AccountConfig = z.object({
  oauthAccount: z
    .object({ organizationUuid: z.string().optional(), emailAddress: z.string().optional() })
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
const UsageResponse = z.object({ cedar_ember: z.unknown().optional() });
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
}

/**
 * Every Claude login on this machine: `$CLAUDE_CONFIG_DIR`, `~/.claude` and each `~/.claude.<name>`
 * profile (the same homes the usage scan reads). The default home keeps its account file beside it,
 * as the CLI does; every other directory keeps it inside.
 */
export function claudeLogins(
  environment: NodeJS.ProcessEnv,
  home: string,
  homeDirectoryNames: readonly string[],
): ClaudeLogin[] {
  const defaultDir = NodePath.join(home, ".claude");
  const configured = environment["CLAUDE_CONFIG_DIR"]?.trim();
  const profiles = homeDirectoryNames
    .filter((name) => name.startsWith(".claude.") && name.length > ".claude.".length)
    .map((name) => NodePath.join(home, name));
  const dirs = [
    ...new Set([...(configured ? [NodePath.normalize(configured)] : []), defaultDir, ...profiles]),
  ];
  return dirs.map((configDir) => ({
    configDir,
    accountConfigPath:
      configDir === defaultDir
        ? NodePath.join(home, ".claude.json")
        : NodePath.join(configDir, ".claude.json"),
  }));
}

export interface ClaudeDeps {
  readonly platform: NodeJS.Platform;
  readonly now: () => number;
  /** The installed CLI's version, sent in the user agent as Claude Code does. */
  readonly version: () => Promise<string>;
  /** A file's text, or null when it does not exist. */
  readonly readText: (path: string) => Promise<string | null>;
  readonly fetch: (url: string, init?: RequestInit) => Promise<Response>;
}

async function readJson<Schema extends z.ZodType>(deps: ClaudeDeps, schema: Schema, path: string) {
  const text = await deps.readText(path);
  return text === null ? undefined : schema.parse(JSON.parse(text));
}

/** macOS keeps the token in the keychain, which the daemon does not read. */
async function accessToken(deps: ClaudeDeps, login: ClaudeLogin): Promise<string | undefined> {
  if (deps.platform === "darwin") return undefined;
  const oauth = (
    await readJson(deps, Credentials, NodePath.join(login.configDir, ".credentials.json"))
  )?.claudeAiOauth;
  if (oauth?.expiresAt !== undefined && oauth.expiresAt <= deps.now()) return undefined;
  return oauth?.accessToken?.trim() || undefined;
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

/** The signed-in account's banked resets; undefined when this daemon has no readable login. */
export async function readClaudeResetCredits(
  login: ClaudeLogin,
  deps: ClaudeDeps,
): Promise<AccountResetCredits | undefined> {
  const token = await accessToken(deps, login);
  if (!token) return undefined;
  const response = await deps.fetch(`${API_BASE}/api/oauth/usage?cedar_ember=1&skip_spend=1`, {
    headers: await claudeHeaders(deps, token),
    signal: timeoutSignal(READ_TIMEOUT_MS),
  });
  if (!response.ok) throw new Error(`Claude usage API returned ${response.status}`);
  const credits = claudeResetCredits(
    UsageResponse.parse(await response.json()).cedar_ember,
    deps.now(),
  );
  if (!credits) return undefined;
  const account = (await readJson(deps, AccountConfig, login.accountConfigPath))?.oauthAccount;
  return { provider: "claude", email: account?.emailAddress?.trim() || null, ...credits };
}

/** Each login's banked resets, one entry per account: two directories signed in as one account count once. */
export async function readClaudeAccounts(
  logins: readonly ClaudeLogin[],
  deps: ClaudeDeps,
): Promise<AccountResetCredits[]> {
  const read = await Promise.all(logins.map((login) => readClaudeResetCredits(login, deps)));
  const seen = new Set<string>();
  return read.flatMap((entry) => {
    if (!entry) return [];
    const key = entry.email?.toLowerCase() ?? `login-${seen.size}`;
    if (seen.has(key)) return [];
    seen.add(key);
    return [entry];
  });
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
  const token = await accessToken(deps, login);
  const account = (await readJson(deps, AccountConfig, login.accountConfigPath))?.oauthAccount;
  const organization = account?.organizationUuid?.trim();
  if (!token || !organization) throw new Error(FAILURES.signedOut);
  return { token, organization };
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
