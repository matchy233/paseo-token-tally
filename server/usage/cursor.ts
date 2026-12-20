// Ported from T3 Code (MIT, Copyright (c) 2026 T3 Tools Inc.)
// Source: packages/provider-cursor/src/server/accountUsage.ts
// Cursor keeps no local history. Its dashboard lists every billed request of the signed-in
// account, so this reads that list with the login Cursor already has on this machine. T3 signs
// in with an API key it exchanges for an access token; Paseo uses the token Cursor stored.
import { createHash } from "node:crypto";
import * as NodeFS from "node:fs/promises";
import * as NodePath from "node:path";

import { asObject, tokenCount, type UsageRecord } from "./records.js";

const API = "https://api2.cursor.sh/aiserver.v1.DashboardService";
const COOKIE_API = "https://cursor.com/api/dashboard/get-filtered-usage-events";
const PAGE_SIZE = 1000;
const REQUEST_TIMEOUT_MS = 10_000;

// Grok's xAI first-party rate entry has no bare alias.
export function cursorRateModel(model: string): string {
  const base = model
    .replace(/^cursor-/, "")
    .replace(/(?:-thinking)?(?:-(?:none|minimal|low|medium|high|xhigh|max))?(?:-fast)?$/, "");
  return base.startsWith("grok-") ? `xai/${base}` : base;
}

export type FetchApi = (url: string, init: RequestInit) => Promise<Response>;

/** What an account read yields: records, or the reason none could be read. */
export type CursorRead =
  | { readonly status: "ok"; readonly accountKey: string; readonly records: UsageRecord[] }
  | { readonly status: "signed-out" }
  | { readonly status: "failed" };

/** Cursor's own login can be an API bearer token or a cursor.com session cookie. */
export type CursorCredential =
  | { readonly kind: "access-token"; readonly token: string }
  | { readonly kind: "session-cookie"; readonly cookie: string };

class Unreadable extends Error {}
const unreadable = (reason: string) => new Unreadable(reason);

const sha256 = (value: string) => createHash("sha256").update(value).digest("hex");

function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value !== null && typeof value === "object") {
    return `{${Object.entries(value)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, entry]) => `${JSON.stringify(key)}:${canonicalJson(entry)}`)
      .join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

/** The longest run at the end of `previous` that opens `current`: one event shown on two pages. */
export function boundaryOverlap(previous: readonly string[], current: readonly string[]): number {
  const sequence = [...current, "", ...previous];
  const lengths = Array.from({ length: sequence.length }, () => 0);
  for (let index = 1; index < sequence.length; index++) {
    let length = lengths[index - 1]!;
    while (length > 0 && sequence[index] !== sequence[length]) length = lengths[length - 1]!;
    if (sequence[index] === sequence[length]) length++;
    lengths[index] = length;
  }
  return lengths.at(-1) ?? 0;
}

class SignedOut extends Error {}

async function requestJson(
  fetchApi: FetchApi,
  url: string,
  headers: Record<string, string>,
  body: string,
): Promise<Record<string, unknown>> {
  let response: Response;
  try {
    response = await fetchApi(url, {
      method: "POST",
      // Never forward credentials through a redirect.
      redirect: "error",
      headers,
      body,
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch {
    throw unreadable("request failed");
  }
  if (response.status === 401 || response.status === 403) throw new SignedOut();
  if (!response.ok) throw unreadable("request failed");
  const parsed: unknown = await response.json().catch(() => {
    throw unreadable("invalid response");
  });
  const fields = asObject(parsed);
  if (fields === null || "error" in fields || "message" in fields || "code" in fields) {
    throw unreadable("error response");
  }
  return fields;
}

async function post(
  fetchApi: FetchApi,
  token: string,
  method: string,
  body: string,
): Promise<Record<string, unknown>> {
  return requestJson(
    fetchApi,
    `${API}/${method}`,
    {
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
      "connect-protocol-version": "1",
    },
    body,
  );
}

async function postSessionCookie(
  fetchApi: FetchApi,
  cookie: string,
  body: string,
): Promise<Record<string, unknown>> {
  return requestJson(
    fetchApi,
    COOKIE_API,
    {
      cookie,
      "content-type": "application/json",
      accept: "application/json",
      origin: "https://cursor.com",
      referer: "https://cursor.com/dashboard?tab=usage",
      "connect-protocol-version": "1",
    },
    body,
  );
}

function accountOf(token: string): string {
  const subject = asObject(
    (() => {
      try {
        return JSON.parse(Buffer.from(token.split(".")[1] ?? "", "base64url").toString("utf8"));
      } catch {
        return null;
      }
    })(),
  )?.["sub"];
  if (typeof subject !== "string" || !subject) throw unreadable("invalid token");
  return sha256(subject);
}

function accountOfCookie(cookie: string): string {
  const match = /(?:^|;\s*)WorkosCursorSessionToken=([^;]*)/.exec(cookie);
  let value = match?.[1] ?? cookie;
  try {
    value = decodeURIComponent(value);
  } catch {
    // Keep the raw value when it is not URL-encoded.
  }
  const user = value.split("::")[0] ?? "";
  return sha256(user.length > 0 ? `cursor-session:${user}` : `cursor-session-cookie:${cookie}`);
}

const positiveId = (value: unknown): number => {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value <= 0) {
    throw unreadable("invalid account");
  }
  return value;
};

interface Page {
  readonly start: number;
  readonly end: number;
  readonly overlap: number;
}

type Normalized = (Omit<UsageRecord, "dedupeKey"> & { dedupeKey: string }) | null;

function normalizeEvent(
  raw: unknown,
  scope: { teamId: number | undefined; sinceMs: number; untilMs: number },
): Normalized {
  const event = asObject(raw) ?? {};
  const usage = asObject(event["tokenUsage"]);
  if (usage === null) return null;
  for (const key of [
    "inputTokens",
    "outputTokens",
    "cacheReadTokens",
    "cacheWriteTokens",
    "totalCents",
  ]) {
    const value = usage[key];
    if (
      value !== undefined &&
      (typeof value !== "number" || !Number.isFinite(value) || value < 0)
    ) {
      throw unreadable("invalid totals");
    }
  }
  const stamp = event["timestamp"];
  const timestampMs = typeof stamp === "string" && stamp.trim() !== "" ? Number(stamp) : stamp;
  const model = event["model"];
  if (typeof timestampMs !== "number" || !Number.isFinite(timestampMs))
    throw unreadable("invalid event");
  if (typeof model !== "string" || !model) throw unreadable("invalid event");
  if (timestampMs < scope.sinceMs || timestampMs > scope.untilMs) return null;
  const totals = {
    uncachedInputTokens: tokenCount(usage["inputTokens"]),
    cachedInputTokens: tokenCount(usage["cacheReadTokens"]),
    cacheCreationTokens: tokenCount(usage["cacheWriteTokens"]),
    outputTokens: tokenCount(usage["outputTokens"]),
    reasoningTokens: 0,
  };
  const reportedCostUsd =
    typeof usage["totalCents"] === "number" ? usage["totalCents"] / 100 : null;
  const sessionId = typeof event["conversationId"] === "string" ? event["conversationId"] : "";
  return {
    provider: "cursor",
    timestampMs,
    model,
    rateModel: cursorRateModel(model),
    sessionId,
    totals,
    reportedCostUsd,
    speed: "standard",
    // No event id is provided, so equal billed rows are told apart by an occurrence index later.
    dedupeKey: sha256(
      JSON.stringify([
        ...(scope.teamId === undefined ? [] : [scope.teamId]),
        timestampMs,
        model,
        sessionId,
        totals,
        reportedCostUsd,
      ]),
    ),
  };
}

type PageFetcher = (
  page: number,
  window: { sinceMs: number; untilMs: number },
  team?: { teamId: number; userId: number },
) => Promise<Record<string, unknown>>;

/** Omitting `teamId` returns personal history; team history also needs the current user. */
async function readScope(
  fetchPage: PageFetcher,
  accountKey: string,
  window: { sinceMs: number; untilMs: number },
  team: { teamId: number; userId: number } | undefined,
): Promise<UsageRecord[]> {
  const normalized: Normalized[] = [];
  const pages: Page[] = [];
  let previousEvents: unknown[] = [];
  let total: number | undefined;
  for (let page = 1; ; page++) {
    // A count can include overlapping page boundaries, so allow room to reconcile them.
    if (page > (total === undefined ? 1000 : Math.ceil(total / PAGE_SIZE) * 2 + 1)) {
      throw unreadable("page limit exceeded");
    }
    const body = await fetchPage(page, window, team);
    const keys = Object.keys(body);
    const count = keys.length === 0 ? 0 : body["totalUsageEventsCount"];
    const events =
      keys.length === 0 || (keys.length === 1 && keys[0] === "totalUsageEventsCount")
        ? []
        : body["usageEventsDisplay"];
    if (
      (count !== undefined &&
        (typeof count !== "number" ||
          !Number.isSafeInteger(count) ||
          count < 0 ||
          (total !== undefined && count !== total))) ||
      !Array.isArray(events) ||
      events.length > PAGE_SIZE ||
      (count === undefined && !Array.isArray(body["usageEventsDisplay"]))
    ) {
      throw unreadable("inconsistent page");
    }
    if (typeof count === "number") total = count;

    const start = normalized.length;
    const firstTimestamp = asObject(events[0])?.["timestamp"];
    // Equal raw events have equal timestamps; skip canonicalizing pages that cannot overlap.
    const mayOverlap =
      (typeof firstTimestamp !== "string" && typeof firstTimestamp !== "number") ||
      previousEvents.some((event) => asObject(event)?.["timestamp"] === firstTimestamp);
    const overlap = mayOverlap
      ? boundaryOverlap(previousEvents.map(canonicalJson), events.map(canonicalJson))
      : 0;
    previousEvents = events;
    for (const raw of events) {
      normalized.push(normalizeEvent(raw, { teamId: team?.teamId, ...window }));
    }
    pages.push({ start, end: normalized.length, overlap });
    if (events.length < PAGE_SIZE) break;
  }

  const rawCount = normalized.length;
  if (total !== undefined && rawCount < total) throw unreadable("incomplete pages");
  let removalsRemaining = total === undefined ? 0 : rawCount - total;
  const occurrences = new Map<string, number>();
  const records: UsageRecord[] = [];
  // The final count proves which boundary copies to remove, including non-token events.
  for (const page of pages) {
    const removalCount = Math.min(removalsRemaining, page.overlap);
    removalsRemaining -= removalCount;
    for (let index = page.start + removalCount; index < page.end; index++) {
      const record = normalized[index];
      if (record === null || record === undefined) continue;
      const occurrence = occurrences.get(record.dedupeKey) ?? 0;
      occurrences.set(record.dedupeKey, occurrence + 1);
      records.push({
        ...record,
        dedupeKey: `cursor-account:${accountKey}:${record.dedupeKey}:${occurrence}`,
      });
    }
  }
  if (removalsRemaining !== 0) throw unreadable("inconsistent boundaries");
  return records;
}

export async function readCursorUsage(
  auth: string | CursorCredential,
  sinceMs: number,
  untilMs: number,
  fetchApi: FetchApi = fetch,
): Promise<CursorRead> {
  const credential: CursorCredential =
    typeof auth === "string" ? { kind: "access-token", token: auth } : auth;
  try {
    if (
      !Number.isFinite(sinceMs) ||
      !Number.isFinite(untilMs) ||
      sinceMs < 0 ||
      sinceMs > untilMs
    ) {
      throw unreadable("invalid window");
    }
    const window = { sinceMs, untilMs };
    if (credential.kind === "session-cookie") {
      const cookie = credential.cookie;
      const accountKey = accountOfCookie(cookie);
      const fetchPage: PageFetcher = (page, scopeWindow) =>
        postSessionCookie(
          fetchApi,
          cookie,
          JSON.stringify({
            page,
            pageSize: PAGE_SIZE,
            startDate: String(scopeWindow.sinceMs),
            endDate: String(scopeWindow.untilMs),
          }),
        );
      const records = await readScope(fetchPage, accountKey, window, undefined);
      return { status: "ok", accountKey, records };
    }
    const token = credential.token;
    const accountKey = accountOf(token);
    const [teams, me] = await Promise.all([
      post(fetchApi, token, "GetTeams", "{}"),
      post(fetchApi, token, "GetMe", "{}"),
    ]);
    const teamIds = [
      ...new Set(
        (Array.isArray(teams["teams"]) ? teams["teams"] : []).map((team) =>
          positiveId(asObject(team)?.["id"]),
        ),
      ),
    ];
    const userId = positiveId(me["userId"]);
    const fetchPage: PageFetcher = (page, scopeWindow, team) =>
      post(
        fetchApi,
        token,
        "GetFilteredUsageEvents",
        JSON.stringify({
          page,
          pageSize: PAGE_SIZE,
          startDate: String(scopeWindow.sinceMs),
          endDate: String(scopeWindow.untilMs),
          ...(team === undefined ? {} : team),
        }),
      );
    const scopes = [
      readScope(fetchPage, accountKey, window, undefined),
      ...teamIds.map((teamId) =>
        readScope(fetchPage, accountKey, window, { teamId, userId }),
      ),
    ];
    const records = (await Promise.all(scopes)).flat();
    return { status: "ok", accountKey, records };
  } catch (error) {
    return error instanceof SignedOut ? { status: "signed-out" } : { status: "failed" };
  }
}

interface SqliteModule {
  DatabaseSync: new (
    path: string,
    options?: { readOnly?: boolean },
  ) => {
    prepare(sql: string): { all(...params: unknown[]): unknown[] };
    close(): void;
  };
}

const ACCESS_TOKEN_KEY = "cursorAuth/accessToken";
const LEGACY_AUTH_KEY = "cursorAuthStatus";
// Cursor 3.x can encrypt stored auth tokens with Electron safeStorage. The daemon cannot
// decrypt them in the background, and ciphertext is not a usable bearer token.
const ENCRYPTED_TOKEN_PREFIX = "cursor-safe-storage:";

function usableToken(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const token = value.trim();
  return token !== "" && !token.startsWith(ENCRYPTED_TOKEN_PREFIX) ? token : null;
}

async function tokenFromDatabase(path: string): Promise<string | null> {
  const specifier: string = "node:sqlite";
  const sqlite = (await import(specifier).catch(() => null)) as SqliteModule | null;
  if (sqlite === null) return null;
  let db: InstanceType<SqliteModule["DatabaseSync"]> | undefined;
  try {
    db = new sqlite.DatabaseSync(path, { readOnly: true });
    const read = (key: string): string | null => {
      const value = asObject(
        db!.prepare("SELECT value FROM ItemTable WHERE key = ?").all(key)[0],
      )?.["value"];
      if (typeof value === "string") return value;
      return value instanceof Uint8Array ? Buffer.from(value).toString("utf8") : null;
    };
    const modern = usableToken(read(ACCESS_TOKEN_KEY));
    if (modern) return modern;
    const legacy = read(LEGACY_AUTH_KEY);
    if (legacy === null) return null;
    return usableToken(asObject(JSON.parse(legacy))?.["accessToken"]);
  } catch {
    return null;
  } finally {
    db?.close();
  }
}

async function tokenFromAuthFile(path: string): Promise<string | null> {
  try {
    const token = asObject(JSON.parse(await NodeFS.readFile(path, "utf8")))?.["accessToken"];
    return usableToken(token);
  } catch {
    return null;
  }
}

function usableCookie(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const raw = value.trim();
  if (raw.length === 0 || raw.startsWith(ENCRYPTED_TOKEN_PREFIX)) return null;
  return raw.includes("WorkosCursorSessionToken=") ? raw : `WorkosCursorSessionToken=${raw}`;
}

async function cookieFromSessionCache(path: string, nowMs: number): Promise<string | null> {
  try {
    const entries: unknown = JSON.parse(await NodeFS.readFile(path, "utf8"));
    if (!Array.isArray(entries)) return null;
    for (const raw of entries) {
      const entry = asObject(raw);
      if (entry?.["Name"] !== "WorkosCursorSessionToken") continue;
      const value = entry["Value"];
      if (typeof value !== "string" || value.trim() === "" || value.startsWith(ENCRYPTED_TOKEN_PREFIX)) {
        continue;
      }
      const domain = typeof entry["Domain"] === "string" ? entry["Domain"].toLowerCase() : "";
      if (domain !== "cursor.com" && !domain.endsWith(".cursor.com")) continue;
      const expires = entry["Expires"];
      if (
        typeof expires === "number" &&
        Number.isFinite(expires) &&
        expires > 0 &&
        expires * 1000 <= nowMs
      ) {
        continue;
      }
      return `WorkosCursorSessionToken=${value.trim()}`;
    }
  } catch {
    return null;
  }
  return null;
}

// Cursor 3.x encrypts its own tokens, but CodexBar keeps a validated cursor.com session cookie
// from Cursor's local login that the dashboard API accepts directly.
async function cookieFromCodexBar(
  environment: NodeJS.ProcessEnv,
  home: string,
  nowMs: number,
): Promise<string | null> {
  const appData = environment["APPDATA"];
  const paths = [
    ...(appData
      ? [
          NodePath.join(appData, "CodexBar", "cursor-session.json"),
          NodePath.join(appData, "com.steipete.codexbar", "cursor-session.json"),
        ]
      : []),
    NodePath.join(home, "Library", "Application Support", "CodexBar", "cursor-session.json"),
    NodePath.join(
      home,
      "Library",
      "Application Support",
      "com.steipete.codexbar",
      "cursor-session.json",
    ),
    NodePath.join(home, ".config", "CodexBar", "cursor-session.json"),
    NodePath.join(home, ".config", "com.steipete.codexbar", "cursor-session.json"),
  ];
  for (const path of paths) {
    const cookie = await cookieFromSessionCache(path, nowMs);
    if (cookie) return cookie;
  }
  return null;
}

/** The Cursor login on this machine: an access token, or a cursor.com session cookie. */
export async function readCursorCredential(
  environment: NodeJS.ProcessEnv,
  home: string,
  nowMs: number = Date.now(),
): Promise<CursorCredential | null> {
  for (const name of ["CURSOR_ACCESS_TOKEN", "CURSOR_TOKEN"]) {
    const value = usableToken(environment[name]);
    if (value) return { kind: "access-token", token: value };
  }
  for (const name of ["CURSOR_COOKIE", "CURSOR_SESSION_TOKEN"]) {
    const value = usableCookie(environment[name]);
    if (value) return { kind: "session-cookie", cookie: value };
  }
  const appData = environment["APPDATA"];
  const databases = [
    ...(appData ? [NodePath.join(appData, "Cursor", "User", "globalStorage", "state.vscdb")] : []),
    NodePath.join(
      home,
      "Library",
      "Application Support",
      "Cursor",
      "User",
      "globalStorage",
      "state.vscdb",
    ),
    NodePath.join(home, ".config", "Cursor", "User", "globalStorage", "state.vscdb"),
  ];
  for (const path of databases) {
    const token = await tokenFromDatabase(path);
    if (token) return { kind: "access-token", token };
  }
  const fileToken = await tokenFromAuthFile(NodePath.join(home, ".config", "cursor", "auth.json"));
  if (fileToken) return { kind: "access-token", token: fileToken };
  const cookie = await cookieFromCodexBar(environment, home, nowMs);
  return cookie ? { kind: "session-cookie", cookie } : null;
}

/** The plaintext access token of the Cursor login on this machine, when one is stored. */
export async function readCursorToken(
  environment: NodeJS.ProcessEnv,
  home: string,
): Promise<string | null> {
  const credential = await readCursorCredential(environment, home);
  return credential?.kind === "access-token" ? credential.token : null;
}
