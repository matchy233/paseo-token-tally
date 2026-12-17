// Ported from T3 Code (MIT, Copyright (c) 2026 T3 Tools Inc.):
// apps/server/src/usage/UsageLimitSources.ts (HTTP quota source reading).
import { z } from "zod";
import type { ExternalUsageSource } from "../../shared/externalUsage.js";
import { sourceLabel, type UsageSourceConfig } from "../../shared/usageSourcesSettings.js";
import type { FetchLike } from "./cliproxy.js";

const HTTP_TIMEOUT_MS = 10_000;
const MAX_BYTES = 1024 * 1024;

const HttpQuotaAccount = z.object({
  id: z.string().min(1),
  label: z.string().min(1),
  providerInstanceId: z.string().min(1).optional(),
  windows: z.array(
    z.object({
      id: z.string().min(1),
      kind: z.enum(["session", "weekly", "monthly", "other"]),
      label: z.string().min(1),
      usedPercent: z.number().min(0).max(100),
      resetsAt: z.string().optional(),
    }),
  ),
});

const HttpQuotaResponse = z.object({
  version: z.literal(1),
  accounts: z.array(HttpQuotaAccount),
});

function timeoutSignal(ms: number): AbortSignal {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ms);
  timer.unref?.();
  return controller.signal;
}

function failureText(error: unknown): string {
  if (error instanceof Error && (error.name === "AbortError" || error.name === "TimeoutError")) {
    return `The HTTP quota source did not answer within ${HTTP_TIMEOUT_MS / 1000} seconds.`;
  }
  return "Could not read the HTTP quota source.";
}

export async function readHttpQuotaSource(
  config: UsageSourceConfig,
  deps: { readonly fetch: FetchLike; readonly now: () => number },
): Promise<ExternalUsageSource> {
  const checkedAt = new Date(deps.now()).toISOString();
  const base = {
    id: config.id,
    kind: "http" as const,
    label: sourceLabel(config.id, config),
    checkedAt,
    accounts: [] as ExternalUsageSource["accounts"],
  };
  let url: URL;
  try {
    url = new URL(config.url);
  } catch {
    return { ...base, error: "Invalid HTTP quota source URL." };
  }
  if (!/^https?:$/.test(url.protocol) || url.username || url.password) {
    return { ...base, error: "Invalid HTTP quota source URL." };
  }
  const headers: Record<string, string> = { Accept: "application/json" };
  const token = config.managementKey.trim();
  if (token.length > 0) headers["Authorization"] = `Bearer ${token}`;
  let response: Response;
  try {
    response = await deps.fetch(url.toString(), {
      method: "GET",
      headers,
      redirect: "error",
      signal: timeoutSignal(HTTP_TIMEOUT_MS),
    });
  } catch (error) {
    return { ...base, error: failureText(error) };
  }
  if (!response.ok) {
    return { ...base, error: `Could not read the HTTP quota source (HTTP ${response.status}).` };
  }
  let text: string;
  try {
    text = await response.text();
  } catch {
    return { ...base, error: "Could not read the HTTP quota source." };
  }
  if (Buffer.byteLength(text, "utf8") > MAX_BYTES) {
    return { ...base, error: "HTTP quota response exceeds 1 MiB." };
  }
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return { ...base, error: "The HTTP quota source returned invalid JSON." };
  }
  const parsed = HttpQuotaResponse.safeParse(json);
  if (!parsed.success) {
    return { ...base, error: "The HTTP quota source returned an unexpected response." };
  }
  return {
    ...base,
    quotaAccounts: parsed.data.accounts.map((account) => ({
      id: account.id,
      label: account.label,
      ...(account.providerInstanceId ? { providerInstanceId: account.providerInstanceId } : {}),
      windows: account.windows.map((window) => ({
        id: window.id,
        kind: window.kind,
        label: window.label,
        usedPercent: window.usedPercent,
        ...(window.resetsAt ? { resetsAt: window.resetsAt } : {}),
      })),
    })),
  };
}
