import { z } from "zod";

import type { ClaudeLimitWindow, ClaudeLoginLimits } from "../../shared/contracts/claudeLimits.js";
import {
  CLAUDE_LOGIN_CONCURRENCY,
  mapWithConcurrency,
  type ClaudeLogin,
  type ClaudeUsage,
  type ClaudeUsageReader,
} from "./claude.js";

// Sync: window ids, labels and plan label of Paseo's Claude usage source
// (plugins/claude-usage-source/server/usage.ts), so these accounts render like its own.
const SESSION_SECONDS = 5 * 60 * 60;
const WEEK_SECONDS = 7 * 24 * 60 * 60;
const PLAN_MULTIPLIER = /^\d+x$/i;
const UNSCOPED = [
  { field: "five_hour", id: "five_hour", label: "Session", durationSeconds: SESSION_SECONDS },
  { field: "seven_day", id: "weekly", label: "Weekly", durationSeconds: WEEK_SECONDS },
] as const;
const LEGACY_SCOPED = [
  { field: "seven_day_opus", name: "Opus" },
  { field: "seven_day_omelette", name: "Omelette" },
] as const;

const ApiNumber = z.coerce.number().finite();
const Window = z.object({ utilization: ApiNumber, resets_at: z.string().nullish() });
const ScopeName = z
  .object({ id: z.string().nullish(), display_name: z.string().nullish() })
  .nullish();
const ScopedEntry = z.object({
  kind: z.literal("weekly_scoped"),
  percent: ApiNumber.nullish(),
  resets_at: z.string().nullish(),
  scope: z.object({ model: ScopeName, surface: ScopeName }),
});

interface ScopedLimit {
  readonly dimension: "model" | "surface";
  readonly id: string | null;
  readonly name: string;
  readonly usedPct: number | null;
  readonly resetsAt: string | null;
}

type Body = Readonly<Record<string, unknown>>;

function unscopedWindows(body: Body): ClaudeLimitWindow[] {
  return UNSCOPED.flatMap(({ field, ...window }) => {
    const read = Window.safeParse(body[field]).data;
    return read
      ? [{ ...window, usedPct: read.utilization, resetsAt: read.resets_at ?? null }]
      : [];
  });
}

function legacyScoped(body: Body): ScopedLimit[] {
  return LEGACY_SCOPED.flatMap(({ field, name }) => {
    const read = Window.safeParse(body[field]).data;
    if (!read) return [];
    const resetsAt = read.resets_at ?? null;
    return [{ dimension: "model", id: null, name, usedPct: read.utilization, resetsAt }];
  });
}

/** The model or surface a limit applies to; a model wins when both are named. */
function scopeOf(scope: z.infer<typeof ScopedEntry>["scope"]) {
  for (const dimension of ["model", "surface"] as const) {
    const id = scope[dimension]?.id?.trim() || null;
    const name = scope[dimension]?.display_name?.trim() || id;
    if (name) return { dimension, id, name };
  }
  return undefined;
}

function scopedLimit(entry: unknown): ScopedLimit[] {
  const read = ScopedEntry.safeParse(entry).data;
  const scope = read && scopeOf(read.scope);
  if (!scope) return [];
  return [{ ...scope, usedPct: read.percent ?? null, resetsAt: read.resets_at ?? null }];
}

const slug = (name: string) =>
  name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");

function isSameLimit(left: ScopedLimit, right: ScopedLimit): boolean {
  if (left.dimension !== right.dimension) return false;
  if (left.id && right.id) return left.id === right.id;
  return slug(left.name) === slug(right.name);
}

/** The API describes one limit both ways while it migrates to `limits[]`, which wins. */
function scopedLimits(body: Body): ScopedLimit[] {
  const limits = legacyScoped(body);
  const entries = Array.isArray(body["limits"]) ? body["limits"] : [];
  for (const limit of entries.flatMap(scopedLimit)) {
    const index = limits.findIndex((candidate) => isSameLimit(candidate, limit));
    const twin = limits[index];
    if (!twin) limits.push(limit);
    else {
      limits[index] = {
        ...limit,
        usedPct: limit.usedPct ?? twin.usedPct,
        resetsAt: limit.resetsAt ?? twin.resetsAt,
      };
    }
  }
  return limits;
}

function uniqueId(candidate: string, taken: ReadonlySet<string>): string {
  let id = candidate;
  for (let suffix = 2; taken.has(id); suffix += 1) id = `${candidate}_${suffix}`;
  return id;
}

function scopedWindows(body: Body): ClaudeLimitWindow[] {
  const taken = new Set<string>();
  return scopedLimits(body).map(({ dimension, id, name, usedPct, resetsAt }) => {
    const windowId = uniqueId(`weekly_${dimension}_${id ?? slug(name)}`, taken);
    taken.add(windowId);
    const label = `Weekly · ${name}`;
    return { id: windowId, label, usedPct, resetsAt, durationSeconds: WEEK_SECONDS };
  });
}

function planLabel({ type, tier }: ClaudeUsage["subscription"]): string | null {
  if (!type) return null;
  const label = type.charAt(0).toUpperCase() + type.slice(1);
  const multiplier = tier?.split("_").pop();
  return multiplier && PLAN_MULTIPLIER.test(multiplier) ? `${label} ${multiplier}` : label;
}

function readError(
  usage: ClaudeUsage,
  configDir: string | null,
  windows: boolean,
): ClaudeLoginLimits["error"] {
  if (usage.failure !== "expired") return usage.failure?.message ?? null;
  return { expiresAt: new Date(usage.expiredAt).toISOString(), configDir, windows };
}

/** Undefined without an email: nothing could tell the account apart from the ones Paseo lists. */
function loginLimits(
  usage: ClaudeUsage | undefined,
  configDir: string | null,
  windows: boolean,
): ClaudeLoginLimits[] {
  if (!usage?.email) return [];
  const body = usage.answer?.body;
  return [
    {
      email: usage.email,
      planLabel: planLabel(usage.subscription),
      windows: body ? [...unscopedWindows(body), ...scopedWindows(body)] : [],
      fetchedAt: usage.answer?.fetchedAt ?? null,
      error: readError(usage, configDir, windows),
    },
  ];
}

/** Each login's limits, one entry per account: the home with the newest answer speaks for it. */
export async function readClaudeLimits(
  logins: readonly ClaudeLogin[],
  usage: ClaudeUsageReader,
): Promise<ClaudeLoginLimits[]> {
  const windows = usage.platform === "win32";
  // One unreadable home must not hide the other accounts.
  const read = await mapWithConcurrency(logins, CLAUDE_LOGIN_CONCURRENCY, async (login) => {
    const answer = await usage.read(login).catch(() => undefined);
    return loginLimits(answer, login.shownDir, windows);
  });
  const accounts = new Map<string, ClaudeLoginLimits>();
  for (const entry of read.flat()) {
    const key = entry.email.toLowerCase();
    const kept = accounts.get(key);
    if (!kept || (entry.fetchedAt ?? "") > (kept.fetchedAt ?? "")) accounts.set(key, entry);
  }
  return [...accounts.values()];
}
