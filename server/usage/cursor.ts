// Ported from T3 Code (MIT, Copyright (c) 2026 T3 Tools Inc.)
// Source: packages/provider-cursor/src/server/accountUsage.ts
// Cursor keeps no local history. Its dashboard lists every billed request of the signed-in
// account, so this reads that list with the login Cursor already has on this machine. T3 signs
// in with an API key it exchanges for an access token; Paseo uses the token Cursor stored.
import { createHash } from "node:crypto";
import * as NodeFS from "node:fs/promises";
import * as NodePath from "node:path";

import { mapLimit } from "../files.js";
import {
  asObject,
  finiteNumber,
  isCount,
  nonEmptyString,
  parseObject,
  type Fields,
} from "../json.js";
import { readDatabase, rowsOf } from "../sqlite.js";
import { tokenCount, type UsageRecord } from "./records.js";

const API = "https://api2.cursor.sh/aiserver.v1.DashboardService";
const PAGE_SIZE = 1000;
const REQUEST_TIMEOUT_MS = 10_000;
const SCOPE_CONCURRENCY = 3;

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

class SignedOut extends Error {}

const sha256 = (value: string) => createHash("sha256").update(value).digest("hex");

/** JSON that is equal for equal events, whatever order their fields came in. */
const canonicalJson = (event: unknown) =>
  JSON.stringify(event, (_, value: unknown) => {
    const fields = asObject(value);
    if (fields === null) return value;
    return Object.fromEntries(Object.entries(fields).sort(([a], [b]) => (a < b ? -1 : 1)));
  });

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

async function post(
  fetchApi: FetchApi,
  token: string,
  method: string,
  body: Fields,
  signal: AbortSignal,
): Promise<Fields> {
  signal.throwIfAborted();
  const response = await fetchApi(`${API}/${method}`, {
    method: "POST",
    // Never forward the access token through a redirect.
    redirect: "error",
    headers: {
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
      "connect-protocol-version": "1",
    },
    body: JSON.stringify(body),
    signal: AbortSignal.any([signal, AbortSignal.timeout(REQUEST_TIMEOUT_MS)]),
  });
  if (response.status === 401 || response.status === 403) throw new SignedOut();
  const fields = response.ok ? asObject(await response.json()) : null;
  if (fields === null || "error" in fields || "message" in fields || "code" in fields) {
    throw new Error("error response");
  }
  return fields;
}

type Call = (method: string, body: Fields) => Promise<Fields>;

function accountOf(token: string): string {
  const claims = Buffer.from(token.split(".")[1] ?? "", "base64url").toString("utf8");
  const subject = nonEmptyString(parseObject(claims)?.["sub"]);
  if (subject === undefined) throw new Error("invalid token");
  return sha256(subject);
}

function positiveId(value: unknown): number {
  if (!isCount(value) || value === 0) throw new Error("invalid account");
  return value;
}

type Keyed = UsageRecord & { readonly dedupeKey: string };

interface Window {
  readonly sinceMs: number;
  readonly untilMs: number;
}

type Team = { readonly teamId: number; readonly userId: number };

const AMOUNTS = [
  "inputTokens",
  "outputTokens",
  "cacheReadTokens",
  "cacheWriteTokens",
  "totalCents",
];

/** Null for an event that bills no tokens, or none inside the window. */
function readEvent(raw: unknown, { sinceMs, untilMs }: Window, team?: Team): Keyed | null {
  const event = asObject(raw);
  const usage = asObject(event?.["tokenUsage"]);
  if (event === null || usage === null) return null;
  const isAmount = (value: unknown) => value === undefined || (finiteNumber(value) ?? -1) >= 0;
  if (!AMOUNTS.every((field) => isAmount(usage[field]))) throw new Error("invalid totals");
  const stamp = event["timestamp"];
  const isText = typeof stamp === "string" && stamp.trim() !== "";
  const timestampMs = finiteNumber(isText ? Number(stamp) : stamp);
  const model = nonEmptyString(event["model"]);
  if (timestampMs === null || model === undefined) throw new Error("invalid event");
  if (timestampMs < sinceMs || timestampMs > untilMs) return null;
  const totals = {
    uncachedInputTokens: tokenCount(usage["inputTokens"]),
    cachedInputTokens: tokenCount(usage["cacheReadTokens"]),
    cacheCreationTokens: tokenCount(usage["cacheWriteTokens"]),
    outputTokens: tokenCount(usage["outputTokens"]),
    reasoningTokens: 0,
  };
  const cents = finiteNumber(usage["totalCents"]);
  const reportedCostUsd = cents === null ? null : cents / 100;
  const sessionId = nonEmptyString(event["conversationId"]) ?? "";
  const identity = [timestampMs, model, sessionId, totals, reportedCostUsd];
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
    dedupeKey: sha256(JSON.stringify(team === undefined ? identity : [team.teamId, ...identity])),
  };
}

/** Omitting `team` returns personal history; team history also needs the current user. */
async function readScope(
  call: Call,
  accountKey: string,
  window: Window,
  team?: Team,
): Promise<UsageRecord[]> {
  const pages: { readonly rows: readonly (Keyed | null)[]; readonly overlap: number }[] = [];
  let previous: readonly unknown[] = [];
  let total: number | undefined;
  let read = 0;
  for (let page = 1; ; page++) {
    // A count can include overlapping page boundaries, so allow room to reconcile them.
    if (page > (total === undefined ? 1000 : Math.ceil(total / PAGE_SIZE) * 2 + 1)) {
      throw new Error("page limit exceeded");
    }
    const body = await call("GetFilteredUsageEvents", {
      page,
      pageSize: PAGE_SIZE,
      startDate: String(window.sinceMs),
      endDate: String(window.untilMs),
      ...team,
    });
    const fields = Object.keys(body);
    const count = fields.length === 0 ? 0 : body["totalUsageEventsCount"];
    const events = fields.every((field) => field === "totalUsageEventsCount")
      ? []
      : body["usageEventsDisplay"];
    const isConsistent = count === undefined || (isCount(count) && count === (total ?? count));
    if (!isConsistent || !Array.isArray(events) || events.length > PAGE_SIZE) {
      throw new Error("inconsistent page");
    }
    total = count ?? total;

    const first = asObject(events[0])?.["timestamp"];
    // Equal raw events have equal timestamps; skip canonicalizing pages that cannot overlap.
    const mayOverlap =
      (typeof first !== "string" && typeof first !== "number") ||
      previous.some((event) => asObject(event)?.["timestamp"] === first);
    const overlap = mayOverlap
      ? boundaryOverlap(previous.map(canonicalJson), events.map(canonicalJson))
      : 0;
    pages.push({ rows: events.map((event) => readEvent(event, window, team)), overlap });
    previous = events;
    read += events.length;
    if (events.length < PAGE_SIZE) break;
  }

  if (total !== undefined && read < total) throw new Error("incomplete pages");
  let surplus = total === undefined ? 0 : read - total;
  const occurrences = new Map<string, number>();
  const records: UsageRecord[] = [];
  // The final count proves which boundary copies to remove, including non-token events.
  for (const { rows, overlap } of pages) {
    const copies = Math.min(surplus, overlap);
    surplus -= copies;
    for (const record of rows.slice(copies)) {
      if (record === null) continue;
      const occurrence = occurrences.get(record.dedupeKey) ?? 0;
      occurrences.set(record.dedupeKey, occurrence + 1);
      const dedupeKey = `cursor-account:${accountKey}:${record.dedupeKey}:${occurrence}`;
      records.push({ ...record, dedupeKey });
    }
  }
  if (surplus !== 0) throw new Error("inconsistent boundaries");
  return records;
}

export async function readCursorUsage(
  token: string,
  sinceMs: number,
  untilMs: number,
  fetchApi: FetchApi = fetch,
): Promise<CursorRead> {
  const controller = new AbortController();
  const call: Call = (method, body) => post(fetchApi, token, method, body, controller.signal);
  try {
    if (!(sinceMs >= 0 && sinceMs <= untilMs && untilMs < Infinity)) {
      throw new Error("invalid window");
    }
    const accountKey = accountOf(token);
    const [{ teams }, { userId }] = await Promise.all([call("GetTeams", {}), call("GetMe", {})]);
    const teamIds = (Array.isArray(teams) ? teams : []).map((team) =>
      positiveId(asObject(team)?.["id"]),
    );
    const me = positiveId(userId);
    const scopes = [undefined, ...[...new Set(teamIds)].map((teamId) => ({ teamId, userId: me }))];
    const records = await mapLimit(scopes, SCOPE_CONCURRENCY, (team) =>
      readScope(call, accountKey, { sinceMs, untilMs }, team).catch((error: unknown) => {
        controller.abort();
        throw error;
      }),
    );
    return { status: "ok", accountKey, records: records.flat() };
  } catch (error) {
    return { status: error instanceof SignedOut ? "signed-out" : "failed" };
  }
}

const savedToken = (fields: Fields | null): string | null =>
  nonEmptyString(fields?.["accessToken"])?.trim() || null;

const tokenFromDatabase = (path: string): Promise<string | null> =>
  readDatabase(path, (db) => {
    const read = (key: string) => {
      const value = rowsOf(db, "SELECT value FROM ItemTable WHERE key = ?", key)[0]?.["value"];
      return value instanceof Uint8Array
        ? Buffer.from(value).toString("utf8")
        : (nonEmptyString(value) ?? "");
    };
    const token = read("cursorAuth/accessToken").trim();
    return token || savedToken(parseObject(read("cursorAuthStatus")));
  }).catch(() => null);

/** The access token of the Cursor login on this machine, from the places Cursor keeps it. */
export async function readCursorToken(
  environment: NodeJS.ProcessEnv,
  home: string,
): Promise<string | null> {
  for (const name of ["CURSOR_ACCESS_TOKEN", "CURSOR_TOKEN"]) {
    const value = environment[name]?.trim();
    if (value) return value;
  }
  const config = NodePath.join(home, ".config");
  const folders = [
    environment["APPDATA"],
    NodePath.join(home, "Library", "Application Support"),
    config,
  ];
  for (const folder of folders) {
    if (!folder) continue;
    const path = NodePath.join(folder, "Cursor", "User", "globalStorage", "state.vscdb");
    const token = await tokenFromDatabase(path);
    if (token !== null) return token;
  }
  return NodeFS.readFile(NodePath.join(config, "cursor", "auth.json"), "utf8").then(
    (text) => savedToken(parseObject(text)),
    () => null,
  );
}
