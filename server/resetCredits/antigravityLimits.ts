import * as NodePath from "node:path";
import { z } from "zod";

import type {
  AntigravityLimitWindow,
  AntigravityLoginLimits,
} from "../../shared/contracts/antigravityLimits.js";
import type { AntigravityHome } from "../antigravityHomes.js";
import type { ProviderConfigClient } from "../claudeHomes.js";

const FRESH_MS = 5 * 60_000;
const ERROR_RETRY_MS = 30_000;
const OVERALL_DEADLINE_MS = 60_000;
export const ANTIGRAVITY_USAGE_TIMEOUT_MS = 30_000;
const SESSION_SECONDS = 5 * 60 * 60;
const WEEK_SECONDS = 7 * 24 * 60 * 60;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+$/;

export const ANTIGRAVITY_AUTH_ENV_KEYS = [
  "GEMINI_API_KEY",
  "GOOGLE_API_KEY",
  "GOOGLE_APPLICATION_CREDENTIALS",
  "GOOGLE_GEMINI_BASE_URL",
  "AGY_ADC_AUTH",
  "GOOGLE_CLOUD_PROJECT",
  "GOOGLE_CLOUD_LOCATION",
  "AGY_LLM_GATEWAY_URL",
  "AGY_LLM_GATEWAY_API_KEY",
  "AGY_LLM_GATEWAY_WIRE_PROTOCOL",
  "AGY_LLM_GATEWAY_MODELS",
  "AGY_LLM_GATEWAY_HEADERS",
] as const;

const OAuthTokenFile = z.object({
  auth_method: z.string().optional(),
  id_token_email: z.string().optional(),
});

const CliSettingsFile = z.object({
  auth: z.object({ type: z.string().optional() }).optional(),
  modelProvider: z.unknown().optional(),
});

const UsageBucket = z.object({
  id: z.string().min(1),
  name: z.string().optional(),
  window: z.string().optional(),
  remaining_fraction: z.number().finite(),
  reset_time: z.string().nullish(),
});

const UsageGroup = z.object({
  name: z.string().min(1),
  buckets: z.array(UsageBucket).optional(),
});

const UsageCommandJson = z.object({
  status: z.string().optional(),
  response: z.string().optional(),
  command: z
    .object({
      name: z.string().optional(),
      data: z
        .object({
          groups: z.array(UsageGroup).optional(),
        })
        .optional(),
    })
    .optional(),
});

/** Extracts a consumer OAuth email from `antigravity-oauth-token`, or null for non-consumer files. */
export function parseAntigravityTokenEmail(raw: string): string | null {
  try {
    const parsed = OAuthTokenFile.safeParse(JSON.parse(raw)).data;
    if (!parsed || parsed.auth_method !== "consumer") return null;
    const email = parsed.id_token_email?.trim().toLowerCase() ?? "";
    return EMAIL_PATTERN.test(email) ? email : null;
  } catch {
    return null;
  }
}

function normalizeGroupLabel(name: string): string {
  const trimmed = name.trim();
  const lower = trimmed.toLowerCase();
  if (lower === "gemini models") return "Gemini";
  if (lower === "claude and gpt models") return "Claude and GPT";
  return trimmed;
}

function normalizePeriod(
  windowKind: string | undefined,
  bucketId: string,
  bucketName: string | undefined,
): { readonly label: string; readonly durationSeconds: number } {
  const w = windowKind?.trim().toLowerCase() ?? "";
  const idLower = bucketId.toLowerCase();
  if (w === "weekly" || idLower.endsWith("-weekly") || /weekly/i.test(bucketName ?? "")) {
    return { label: "Weekly", durationSeconds: WEEK_SECONDS };
  }
  if (w === "5h" || idLower.endsWith("-5h") || /five\s*hour|5[\s-]*h/i.test(bucketName ?? "")) {
    return { label: "5h", durationSeconds: SESSION_SECONDS };
  }
  return {
    label: windowKind?.trim() || bucketName?.trim() || bucketId,
    durationSeconds: SESSION_SECONDS,
  };
}

function validResetTime(value: string | null | undefined): string | null {
  if (!value) return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) && parsed > 0 ? new Date(parsed).toISOString() : null;
}

function fallbackBucketId(groupLabel: string, period: "Weekly" | "5h"): string {
  const suffix = period === "Weekly" ? "weekly" : "5h";
  const lower = groupLabel.toLowerCase();
  if (lower === "gemini") return `gemini-${suffix}`;
  if (lower.includes("claude") && lower.includes("gpt")) return `3p-${suffix}`;
  const slug = lower.replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "quota";
  return `${slug}-${suffix}`;
}

/** Parses `agy usage --json` stdout into limit windows matching Paseo's Antigravity usage source. */
export function parseAntigravityUsageJson(stdout: string): AntigravityLimitWindow[] {
  let raw: unknown;
  try {
    raw = JSON.parse(stdout.trim());
  } catch {
    return [];
  }
  const parsed = UsageCommandJson.safeParse(raw).data;
  if (!parsed) return [];

  const groups = parsed.command?.data?.groups;
  if (groups && groups.length > 0) {
    const windows: AntigravityLimitWindow[] = [];
    for (const group of groups) {
      const groupLabel = normalizeGroupLabel(group.name);
      for (const bucket of group.buckets ?? []) {
        const clampedRemaining = Math.max(0, Math.min(1, bucket.remaining_fraction));
        const usedPct = Math.max(0, Math.min(100, Math.round((1 - clampedRemaining) * 10_000) / 100));
        const period = normalizePeriod(bucket.window, bucket.id, bucket.name);
        windows.push({
          id: bucket.id,
          label: `${groupLabel} · ${period.label}`,
          usedPct,
          resetsAt: validResetTime(bucket.reset_time),
          durationSeconds: period.durationSeconds,
        });
      }
    }
    if (windows.length > 0) return windows;
  }

  // Fallback for older agy builds that populate only the TSV `response` string.
  if (!parsed.response) return [];
  const fallback: AntigravityLimitWindow[] = [];
  for (const line of parsed.response.split(/\r?\n/)) {
    const [rawGroup, rawPeriod, rawRemaining, rawReset] = line.trim().split("\t");
    if (!rawGroup || !rawPeriod || !rawRemaining) continue;
    const periodMatch = /^(Weekly|Five Hour) Limit Remaining$/i.exec(rawPeriod.trim());
    const pctMatch = /^(\d{1,3}(?:\.\d+)?)%$/.exec(rawRemaining.trim());
    if (!periodMatch || !pctMatch) continue;
    const remainingPct = Number(pctMatch[1]);
    if (!Number.isFinite(remainingPct) || remainingPct < 0 || remainingPct > 100) continue;
    const groupLabel = normalizeGroupLabel(rawGroup);
    const isWeekly = periodMatch[1]!.toLowerCase() === "weekly";
    const periodLabel = isWeekly ? "Weekly" : "5h";
    fallback.push({
      id: fallbackBucketId(groupLabel, periodLabel),
      label: `${groupLabel} · ${periodLabel}`,
      usedPct: Math.max(0, Math.min(100, Math.round((100 - remainingPct) * 100) / 100)),
      resetsAt: validResetTime(rawReset),
      durationSeconds: isWeekly ? WEEK_SECONDS : SESSION_SECONDS,
    });
  }
  return fallback;
}

export interface AntigravityLimitsDeps {
  readonly now: () => number;
  /** Reads a file's UTF-8 text, or returns null when missing. */
  readonly readText: (path: string) => Promise<string | null>;
  /** Runs `agy --gemini_dir=<dir> usage --json` with file-backed OAuth storage forced. */
  readonly runUsage: (geminiDir: string) => Promise<string>;
  readonly overallDeadlineMs?: number;
}

/** Builds a clean env for `agy usage --json` so file-backed tokens are isolated and auto-update stays off. */
export function antigravityUsageEnv(base: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    ...base,
    AGY_CLI_FORCE_FILE_TOKEN_STORAGE: "1",
    AGY_CLI_DISABLE_AUTO_UPDATE: "true",
  };
  for (const key of ANTIGRAVITY_AUTH_ENV_KEYS) delete env[key];
  return env;
}

const ExecErrorFields = z.object({
  killed: z.boolean().optional(),
  code: z.union([z.string(), z.number()]).optional(),
  stderr: z.string().optional(),
});

function firstNonEmptyLine(value: string | undefined): string | null {
  if (!value) return null;
  for (const line of value.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (trimmed) return trimmed;
  }
  return null;
}

function rawErrorMessage(err: unknown): string {
  if (err instanceof Error) return err.message.trim();
  return typeof err === "string" ? err.trim() : "";
}

export function formatAntigravityUsageError(
  err: unknown,
  timeoutMs: number = ANTIGRAVITY_USAGE_TIMEOUT_MS,
): string {
  const fields = ExecErrorFields.safeParse(err).data ?? {};
  if (fields.killed === true || fields.code === "ETIMEDOUT") {
    return `Antigravity usage command timed out after ${Math.round(timeoutMs / 1000)}s.`;
  }
  if (fields.code === "ENOENT") {
    return "Antigravity CLI (agy) was not found in PATH.";
  }
  const stderrLine = firstNonEmptyLine(fields.stderr);
  if (stderrLine) return stderrLine;
  const raw = rawErrorMessage(err);
  if (raw && !raw.startsWith("Command failed:")) return raw;
  return "Antigravity usage command failed.";
}

async function isPersonalOAuthDir(deps: AntigravityLimitsDeps, geminiDir: string): Promise<boolean> {
  const raw = await deps
    .readText(NodePath.join(geminiDir, "antigravity-cli", "settings.json"))
    .catch(() => null);
  if (raw === null) return true;
  try {
    const settings = CliSettingsFile.safeParse(JSON.parse(raw)).data;
    if (!settings) return true;
    if (settings.modelProvider) return false;
    if (settings.auth?.type && settings.auth.type !== "oauth-personal") return false;
    return true;
  } catch {
    return true;
  }
}

async function readDirEmail(deps: AntigravityLimitsDeps, geminiDir: string): Promise<string | null> {
  if (!(await isPersonalOAuthDir(deps, geminiDir))) return null;
  const raw = await deps
    .readText(NodePath.join(geminiDir, "antigravity-cli", "antigravity-oauth-token"))
    .catch(() => null);
  return raw === null ? null : parseAntigravityTokenEmail(raw);
}

interface CachedReading {
  readonly checkedAt: number;
  readonly email: string;
  readonly windows: readonly AntigravityLimitWindow[];
  readonly fetchedAt: string | null;
  readonly error: string | null;
}

export function createAntigravityLimitsReader(
  deps: AntigravityLimitsDeps,
  homes: (paseo?: ProviderConfigClient) => Promise<readonly AntigravityHome[]>,
) {
  const cache = new Map<string, CachedReading>();
  const inflight = new Map<string, Promise<AntigravityLoginLimits | null>>();
  // Reader-wide queue so overlapping RPCs with different home orders still run one `agy` probe at a time.
  let probeTail: Promise<void> = Promise.resolve();

  function enqueueProbe<T>(run: () => Promise<T>): Promise<T> {
    const result = probeTail.then(run);
    probeTail = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  function cachedResult(
    home: AntigravityHome,
    email: string,
    existing: CachedReading,
  ): AntigravityLoginLimits {
    return {
      email,
      isDefault: home.isDefault,
      planLabel: null,
      windows: [...existing.windows],
      fetchedAt: existing.fetchedAt,
      error: existing.error,
    };
  }

  async function readOne(
    home: AntigravityHome,
    deadlineMs: number,
    target: string | null | undefined,
  ): Promise<AntigravityLoginLimits | null> {
    if (target === null && !home.isDefault) return null;
    const email = await readDirEmail(deps, home.geminiDir);
    if (!email || (typeof target === "string" && email !== target.toLowerCase())) return null;

    const existing = cache.get(home.geminiDir);
    const sameEmailExisting = existing && existing.email === email ? existing : undefined;
    const ttlMs = sameEmailExisting?.error ? ERROR_RETRY_MS : FRESH_MS;
    if (sameEmailExisting && deps.now() - sameEmailExisting.checkedAt < ttlMs) {
      return cachedResult(home, email, sameEmailExisting);
    }

    const active = inflight.get(home.geminiDir);
    if (active) {
      const result = await active;
      return result?.email === email ? result : null;
    }

    if (deps.now() >= deadlineMs) {
      if (sameEmailExisting) return cachedResult(home, email, sameEmailExisting);
      return {
        email,
        isDefault: home.isDefault,
        planLabel: null,
        windows: [],
        fetchedAt: null,
        error: "Antigravity quota refresh timed out waiting for earlier accounts.",
      };
    }

    const task = (async (): Promise<AntigravityLoginLimits | null> => {
      const prev = sameEmailExisting;
      try {
        const stdout = await enqueueProbe(() => deps.runUsage(home.geminiDir));
        const windows = parseAntigravityUsageJson(stdout);
        if (windows.length === 0) {
          throw new Error("Antigravity returned no quota windows.");
        }
        const fetchedAt = new Date(deps.now()).toISOString();
        const entry: CachedReading = {
          checkedAt: deps.now(),
          email,
          windows,
          fetchedAt,
          error: null,
        };
        cache.set(home.geminiDir, entry);
        return cachedResult(home, email, entry);
      } catch (err) {
        const message = formatAntigravityUsageError(err);
        const entry: CachedReading = {
          checkedAt: deps.now(),
          email,
          windows: prev?.windows ?? [],
          fetchedAt: prev?.fetchedAt ?? null,
          error: message,
        };
        cache.set(home.geminiDir, entry);
        return cachedResult(home, email, entry);
      } finally {
        inflight.delete(home.geminiDir);
      }
    })();

    inflight.set(home.geminiDir, task);
    return task;
  }

  return async (
    paseo?: ProviderConfigClient,
    target?: string | null,
  ): Promise<{ accounts: AntigravityLoginLimits[] }> => {
    const deadlineMs = deps.now() + (deps.overallDeadlineMs ?? OVERALL_DEADLINE_MS);
    const discovered = await homes(paseo);
    const byEmail = new Map<string, AntigravityLoginLimits>();
    for (const home of discovered) {
      const entry = await readOne(home, deadlineMs, target).catch(() => null);
      if (!entry) continue;
      if (target !== undefined) return { accounts: [entry] };
      const key = entry.email.toLowerCase();
      const kept = byEmail.get(key);
      if (!kept) {
        byEmail.set(key, entry);
        continue;
      }
      const isDefault = Boolean(kept.isDefault || entry.isDefault);
      const newer =
        (entry.fetchedAt ?? "") > (kept.fetchedAt ?? "") ||
        (entry.windows.length > 0 && kept.windows.length === 0);
      byEmail.set(key, { ...(newer ? entry : kept), isDefault });
    }
    return { accounts: [...byEmail.values()] };
  };
}
