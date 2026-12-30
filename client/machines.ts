import type { UsageSummary } from "../shared/usage.js";
import { type MergedUsageSummary, PROVIDER_LABELS } from "./aggregate.js";
import {
  type HostState,
  type HostUsage,
  type MergedUsage,
  mergeHostUsage,
  orderHosts,
} from "./hosts.js";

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

export const HOST_STATE_TEXT: Record<Exclude<HostState, "ok" | "failed">, string> = {
  offline: "offline",
  loading: "loading",
  "not-installed": "has no Token Tally plugin",
  incompatible: "needs a plugin update",
};

/** The screen's own host, the one machine whose settings its backend reaches. */
export interface SettingsTarget {
  readonly serverId: string;
  readonly label: string;
  /** Why the machine cannot be read or written now; null when it can. */
  readonly unavailable: string | null;
}

export function settingsTarget(
  hosts: readonly HostUsage[],
  localServerId: string,
): SettingsTarget | undefined {
  const host = hosts.find(({ serverId }) => serverId === localServerId);
  if (!host) return undefined;
  const { serverId, label, state } = host;
  const reachable = state === "ok" || state === "loading" || state === "failed";
  return { serverId, label, unavailable: reachable ? null : HOST_STATE_TEXT[state] };
}

/** One line per shown machine that ignored its custom prices; see `PricingInfo.overridesError`. */
export function overrideNotices(hosts: readonly HostUsage[]): string[] {
  return hosts.flatMap(({ label, summary }) => {
    const error = summary?.pricing.overridesError;
    if (error === undefined) return [];
    return hosts.length > 1
      ? [`${label} ignored its custom prices: ${error}`]
      : [`Custom prices ignored: ${error}`];
  });
}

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
  return HOST_STATE_TEXT[host.state];
}

/** The lines under the header; `hosts` are the selected machines in display order. */
export function machineNotice(
  hosts: readonly HostUsage[],
  merged: MergedUsage,
  timeZone: string,
): readonly string[] | null {
  if (hosts.length < 2) return null;
  const labels = new Map(hosts.map((host) => [host.serverId, host.label]));
  const loadingHosts = hosts.filter((host) => host.state === "loading");
  const loadingSummary =
    loadingHosts.length === 1
      ? ` · ${loadingHosts[0]!.label} loading`
      : loadingHosts.length > 1
        ? ` · ${loadingHosts.length} loading`
        : "";
  const parts = [`${merged.counted.length} of ${hosts.length} machines counted${loadingSummary}`];
  for (const host of hosts) {
    if (host.state === "loading") continue;
    const status = hostStatusText(host, timeZone);
    if (status) parts.push(`${host.label} ${status}`);
  }
  for (const { serverId, provider, duplicateOf } of merged.skipped) {
    parts.push(
      `${PROVIDER_LABELS[provider]} on ${labels.get(serverId)} skipped, same files as ${labels.get(duplicateOf)}`,
    );
  }
  return parts;
}

export interface MachineQuery<Answer extends { readonly summary: UsageSummary }> {
  readonly serverId: string;
  readonly label: string;
  readonly online: boolean;
  readonly data?: Answer;
  readonly placeholder: boolean;
  readonly fetching: boolean;
  readonly error: unknown;
}

export interface MachineView<Answer extends { readonly summary: UsageSummary }> {
  /** Every machine in display order: this host first, then by label. */
  readonly hosts: readonly HostUsage[];
  readonly merged: MergedUsage;
  /** The first counted machine's answer, carrying the merged summary. */
  readonly usage: (Answer & { readonly summary: MergedUsageSummary }) | undefined;
  /** A counted machine still shows another range's answer. */
  readonly stale: boolean;
  readonly refreshing: boolean;
  readonly error: Error | null;
  /** Selected online machines, the ones a refresh asks again. */
  readonly live: readonly string[];
}

function pageError(shown: readonly HostUsage[], merged: MergedUsage): Error | null {
  if (merged.summary) {
    const failed = shown.find((host) => host.state === "ok" && host.stale && host.message);
    return failed?.message ? new Error(failed.message) : null;
  }
  if (shown.some((host) => host.state === "loading")) return null;
  return new Error(shown.find((host) => host.message)?.message ?? "No machine could be read.");
}

function dropStalePlaceholders<Answer extends { readonly summary: UsageSummary }>(
  queries: readonly MachineQuery<Answer>[],
  hidden: ReadonlySet<string>,
): readonly MachineQuery<Answer>[] {
  const hasFreshShown = queries.some(
    (query) => !hidden.has(query.serverId) && query.data !== undefined && !query.placeholder,
  );
  return hasFreshShown
    ? queries.map((query) => (query.placeholder ? { ...query, data: undefined } : query))
    : queries;
}

export function combineMachines<Answer extends { readonly summary: UsageSummary }>(
  queries: readonly MachineQuery<Answer>[],
  localServerId: string,
  hidden: ReadonlySet<string>,
): MachineView<Answer> {
  // Never mix another range's placeholder buckets with fresh answers from the active range.
  const effective = dropStalePlaceholders(queries, hidden);
  const byId = new Map(effective.map((query) => [query.serverId, query]));
  const hosts = orderHosts(
    effective.map((query) => hostUsage({ ...query, summary: query.data?.summary })),
    localServerId,
  );
  const shown = hosts.filter((host) => !hidden.has(host.serverId));
  const merged = mergeHostUsage(hosts, new Set(shown.map((host) => host.serverId)));
  const live = shown.flatMap((host) => (byId.get(host.serverId)?.online ? [host.serverId] : []));
  const first = merged.counted[0] === undefined ? undefined : byId.get(merged.counted[0])?.data;
  return {
    hosts,
    merged,
    usage: first && merged.summary ? { ...first, summary: merged.summary } : undefined,
    stale: merged.counted.some((id) => byId.get(id)?.placeholder),
    refreshing: live.some((id) => byId.get(id)?.fetching),
    error: pageError(shown, merged),
    live,
  };
}
