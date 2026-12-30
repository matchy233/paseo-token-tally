import * as NodePath from "node:path";
import { z } from "zod";

import type {
  AntigravityLimitWindow,
  AntigravityLoginLimits,
} from "../../shared/contracts/antigravityLimits.js";
import type { AntigravityHome } from "../antigravityHomes.js";
import type { ProviderConfigClient } from "../claudeHomes.js";
import { parseObject } from "../json.js";

const FRESH_MS = 5 * 60_000;
const ERROR_RETRY_MS = 30_000;
const OVERALL_DEADLINE_MS = 60_000;
export const ANTIGRAVITY_USAGE_TIMEOUT_MS = 30_000;
const WEEKLY = { label: "Weekly", durationSeconds: 7 * 24 * 60 * 60, inName: /weekly/i };
const SESSION = { label: "5h", durationSeconds: 5 * 60 * 60, inName: /five\s*hour|5[\s-]*h/i };
const GROUP_LABELS = new Map([
  ["gemini models", "Gemini"],
  ["claude and gpt models", "Claude and GPT"],
]);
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
  const token = OAuthTokenFile.safeParse(parseObject(raw)).data;
  const email = token?.id_token_email?.trim().toLowerCase() ?? "";
  return token?.auth_method === "consumer" && EMAIL_PATTERN.test(email) ? email : null;
}

const groupLabel = (name: string): string =>
  GROUP_LABELS.get(name.trim().toLowerCase()) ?? name.trim();

const percent = (hundredths: number): number =>
  Math.max(0, Math.min(100, Math.round(hundredths) / 100));

function bucketPeriod({ id, name = "", window = "" }: z.infer<typeof UsageBucket>) {
  const known = [WEEKLY, SESSION].find(({ label, inName }) => {
    const kind = label.toLowerCase();
    return (
      window.trim().toLowerCase() === kind ||
      id.toLowerCase().endsWith(`-${kind}`) ||
      inName.test(name)
    );
  });
  return known ?? { ...SESSION, label: window.trim() || name.trim() || id };
}

function validResetTime(value: string | null | undefined): string | null {
  const time = Date.parse(value ?? "");
  return time > 0 ? new Date(time).toISOString() : null;
}

function fallbackBucketId(label: string, period: string): string {
  const name = label.toLowerCase();
  const isShared = name.includes("claude") && name.includes("gpt");
  const slug = isShared ? "3p" : name.replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  return `${slug || "quota"}-${period.toLowerCase()}`;
}

/** One line of the tab-separated `response`: group, period, percent left and reset time. */
function windowFromLine(line: string): AntigravityLimitWindow[] {
  const [group, period = "", left = "", reset] = line.trim().split("\t");
  const kind = /^(Weekly|Five Hour) Limit Remaining$/i.exec(period.trim())?.[1];
  const remaining = Number(/^(\d{1,3}(?:\.\d+)?)%$/.exec(left.trim())?.[1] ?? NaN);
  if (!group || !kind || !(remaining <= 100)) return [];
  const { label, durationSeconds } = kind.toLowerCase() === "weekly" ? WEEKLY : SESSION;
  return [
    {
      id: fallbackBucketId(groupLabel(group), label),
      label: `${groupLabel(group)} · ${label}`,
      usedPct: percent((100 - remaining) * 100),
      resetsAt: validResetTime(reset),
      durationSeconds,
    },
  ];
}

/** Parses `agy usage --json` stdout into limit windows matching Paseo's Antigravity usage source. */
export function parseAntigravityUsageJson(stdout: string): AntigravityLimitWindow[] {
  const usage = UsageCommandJson.safeParse(parseObject(stdout.trim())).data;
  const windows = (usage?.command?.data?.groups ?? []).flatMap(({ name, buckets = [] }) =>
    buckets.map((bucket) => {
      const { label, durationSeconds } = bucketPeriod(bucket);
      return {
        id: bucket.id,
        label: `${groupLabel(name)} · ${label}`,
        usedPct: percent((1 - bucket.remaining_fraction) * 10_000),
        resetsAt: validResetTime(bucket.reset_time),
        durationSeconds,
      };
    }),
  );
  // Older agy builds fill only the text `response`.
  return windows.length > 0
    ? windows
    : (usage?.response ?? "").split(/\r?\n/).flatMap(windowFromLine);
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

export function formatAntigravityUsageError(
  err: unknown,
  timeoutMs: number = ANTIGRAVITY_USAGE_TIMEOUT_MS,
): string {
  const { killed, code, stderr = "" } = ExecErrorFields.safeParse(err).data ?? {};
  if (killed || code === "ETIMEDOUT") {
    return `Antigravity usage command timed out after ${Math.round(timeoutMs / 1000)}s.`;
  }
  if (code === "ENOENT") return "Antigravity CLI (agy) was not found in PATH.";
  const [stderrLine] = stderr.split(/\r?\n/).flatMap((line) => line.trim() || []);
  if (stderrLine) return stderrLine;
  const message = (err instanceof Error ? err.message : typeof err === "string" ? err : "").trim();
  return message && !message.startsWith("Command failed:")
    ? message
    : "Antigravity usage command failed.";
}

async function isPersonalOAuthDir(
  deps: AntigravityLimitsDeps,
  geminiDir: string,
): Promise<boolean> {
  const raw = await deps
    .readText(NodePath.join(geminiDir, "antigravity-cli", "settings.json"))
    .catch(() => null);
  const settings = CliSettingsFile.safeParse(parseObject(raw ?? "")).data;
  return (
    !settings?.modelProvider && (settings?.auth?.type || "oauth-personal") === "oauth-personal"
  );
}

async function readDirEmail(
  deps: AntigravityLimitsDeps,
  geminiDir: string,
): Promise<string | null> {
  if (!(await isPersonalOAuthDir(deps, geminiDir))) return null;
  const token = NodePath.join(geminiDir, "antigravity-cli", "antigravity-oauth-token");
  return parseAntigravityTokenEmail((await deps.readText(token)) ?? "");
}

export function createAntigravityLimitsReader(
  deps: AntigravityLimitsDeps,
  homes: (paseo?: ProviderConfigClient) => Promise<readonly AntigravityHome[]>,
) {
  const readings = new Map<string, { checkedAt: number; limits: AntigravityLoginLimits }>();
  const inflight = new Map<string, Promise<AntigravityLoginLimits>>();
  // Reader-wide queue so overlapping RPCs with different home orders still run one `agy` probe at a time.
  let lastProbe: Promise<unknown> = Promise.resolve();

  /** The current windows, or the last good ones with the reason. */
  async function probe(geminiDir: string, last: AntigravityLoginLimits) {
    const answer = lastProbe.then(() => deps.runUsage(geminiDir));
    lastProbe = answer.catch(() => undefined);
    let limits: AntigravityLoginLimits;
    try {
      const windows = parseAntigravityUsageJson(await answer);
      if (windows.length === 0) throw new Error("Antigravity returned no quota windows.");
      limits = { ...last, windows, fetchedAt: new Date(deps.now()).toISOString(), error: null };
    } catch (error) {
      limits = { ...last, error: formatAntigravityUsageError(error) };
    }
    readings.set(geminiDir, { checkedAt: deps.now(), limits });
    inflight.delete(geminiDir);
    return limits;
  }

  async function readOne(
    { geminiDir, isDefault }: AntigravityHome,
    deadlineMs: number,
    target: string | null | undefined,
  ): Promise<AntigravityLoginLimits | null> {
    if (target === null && !isDefault) return null;
    const email = await readDirEmail(deps, geminiDir);
    if (!email || (typeof target === "string" && email !== target.toLowerCase())) return null;

    const saved = readings.get(geminiDir);
    const known = saved?.limits.email === email ? saved : undefined;
    const unread = { email, planLabel: null, windows: [], fetchedAt: null, error: null };
    const last = { ...(known?.limits ?? unread), isDefault };
    const ttlMs = last.error ? ERROR_RETRY_MS : FRESH_MS;
    if (known && deps.now() - known.checkedAt < ttlMs) return last;

    // No await between this lookup and the `set`, so concurrent reads share one probe.
    const active = inflight.get(geminiDir);
    if (active) {
      const limits = await active;
      return limits.email === email ? limits : null;
    }
    if (deps.now() >= deadlineMs) {
      const error = "Antigravity quota refresh timed out waiting for earlier accounts.";
      return known ? last : { ...last, error };
    }
    const task = probe(geminiDir, last);
    inflight.set(geminiDir, task);
    return task;
  }

  return async (
    paseo?: ProviderConfigClient,
    target?: string | null,
  ): Promise<{ accounts: AntigravityLoginLimits[] }> => {
    const deadlineMs = deps.now() + (deps.overallDeadlineMs ?? OVERALL_DEADLINE_MS);
    const byEmail = new Map<string, AntigravityLoginLimits>();
    for (const home of await homes(paseo)) {
      const entry = await readOne(home, deadlineMs, target).catch(() => null);
      if (!entry) continue;
      if (target !== undefined) return { accounts: [entry] };
      const kept = byEmail.get(entry.email);
      const isNewer =
        !kept ||
        (entry.fetchedAt ?? "") > (kept.fetchedAt ?? "") ||
        (entry.windows.length > 0 && kept.windows.length === 0);
      const isDefault = Boolean(kept?.isDefault || entry.isDefault);
      byEmail.set(entry.email, { ...(isNewer ? entry : kept), isDefault });
    }
    return { accounts: [...byEmail.values()] };
  };
}
