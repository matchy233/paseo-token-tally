import type { UsageSummary } from "../shared/usage.js";
import { PROVIDER_LABELS } from "./aggregate.js";
import type { HostState, HostUsage, MergedUsage } from "./hosts.js";

type FailedState = Exclude<HostState, "ok" | "loading">;

// Sync with packages/app/src/plugins/hosts/index.ts (resolve) and
// packages/server/src/server/plugins/runtime.ts (invoke); the daemon sends no code that tells these apart.
const OFFLINE_PREFIXES = ["Unknown Paseo host:", "Paseo host is disconnected:"];
const NOT_INSTALLED_PREFIX = "Request failed: Plugin is not available:";
const MISSING_RPC = / does not contribute RPC /;

export function hostStateFromError(error: unknown): { state: FailedState; message: string } {
  const message = error instanceof Error ? error.message : String(error);
  if (OFFLINE_PREFIXES.some((prefix) => message.startsWith(prefix))) {
    return { state: "offline", message };
  }
  if (message.startsWith(NOT_INSTALLED_PREFIX)) return { state: "not-installed", message };
  if ((error instanceof Error && error.name === "ZodError") || MISSING_RPC.test(message)) {
    return { state: "incompatible", message };
  }
  return { state: "failed", message };
}

export interface HostQuery {
  readonly serverId: string;
  readonly label: string;
  readonly online: boolean;
  readonly summary?: UsageSummary;
  /** The summary is another range's answer, kept on screen while this range loads. */
  readonly placeholder: boolean;
  readonly error: unknown;
}

export function hostUsage(query: HostQuery): HostUsage {
  const { serverId, label, online, summary, placeholder, error } = query;
  const usable = summary && (online || !placeholder) ? summary : undefined;
  if (usable) {
    if (!online)
      return { serverId, label, state: "ok", summary: usable, stale: true, message: "offline" };
    const failure = error ? { message: hostStateFromError(error).message } : {};
    return { serverId, label, state: "ok", summary: usable, stale: !!error, ...failure };
  }
  if (!online) return { serverId, label, state: "offline" };
  if (error) return { serverId, label, ...hostStateFromError(error) };
  return { serverId, label, state: "loading" };
}

export function machineFilterLabel(
  hosts: readonly Pick<HostUsage, "serverId" | "label">[],
  hidden: ReadonlySet<string>,
): string {
  const shown = hosts.filter((host) => !hidden.has(host.serverId));
  if (shown.length === hosts.length) return "All machines";
  const [only] = shown;
  return shown.length === 1 && only ? only.label : `${shown.length} machines`;
}

export function toggleMachine(
  serverIds: readonly string[],
  hidden: ReadonlySet<string>,
  serverId: string,
): ReadonlySet<string> {
  const next = new Set(hidden);
  if (next.has(serverId)) next.delete(serverId);
  else next.add(serverId);
  return serverIds.every((id) => next.has(id)) ? hidden : next;
}

const STATE_TEXT: Record<Exclude<HostState, "ok" | "failed">, string> = {
  offline: "offline",
  loading: "loading",
  "not-installed": "has no Cost & usage plugin",
  incompatible: "needs a plugin update",
};

function readTime(iso: string, timeZone: string): string {
  return new Date(iso).toLocaleTimeString("en-US", {
    hour: "numeric",
    minute: "2-digit",
    timeZone,
  });
}

/** What a host's row says about it, or null when it counts with fresh data. */
export function hostStatusText(host: HostUsage, timeZone: string): string | null {
  if (host.state === "ok") {
    if (!host.stale || !host.summary) return null;
    const reason = host.message ? `${host.message}, ` : "";
    return `${reason}from ${readTime(host.summary.readAt, timeZone)}`;
  }
  if (host.state === "failed") return `failed: ${host.message ?? "unknown error"}`;
  return STATE_TEXT[host.state];
}

/** The line under the header; `hosts` are the selected machines in display order. */
export function machineNotice(
  hosts: readonly HostUsage[],
  merged: MergedUsage,
  timeZone: string,
): string | null {
  if (hosts.length < 2) return null;
  const labels = new Map(hosts.map((host) => [host.serverId, host.label]));
  const parts = [`${merged.counted.length} of ${hosts.length} machines counted`];
  for (const host of hosts) {
    const status = hostStatusText(host, timeZone);
    if (status) parts.push(`${host.label} ${status}`);
  }
  for (const { serverId, provider, duplicateOf } of merged.skipped) {
    parts.push(
      `${PROVIDER_LABELS[provider]} on ${labels.get(serverId)} skipped, same files as ${labels.get(duplicateOf)}`,
    );
  }
  return parts.join(" · ");
}
