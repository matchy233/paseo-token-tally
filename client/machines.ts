import type { UsageSummary } from "../shared/usage.js";
import { PROVIDER_LABELS } from "./aggregate.js";
import { english, type MessageKey, type Translate } from "./translations.js";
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

const HOST_STATE_KEYS: Record<Exclude<HostState, "ok" | "failed">, MessageKey> = {
  offline: "machines.offline",
  loading: "machines.loading",
  "not-installed": "machines.noPlugin",
  incompatible: "machines.incompatible",
};

function readTime(iso: string, timeZone: string): string {
  return new Date(iso).toLocaleTimeString("en-US", {
    hour: "numeric",
    minute: "2-digit",
    timeZone,
  });
}

/** What a host's row says about it, or null when it counts with fresh data. */
export function hostStatusText(
  host: HostUsage,
  timeZone: string,
  t: Translate = english,
): string | null {
  if (host.state === "ok") {
    if (!host.stale || !host.summary) return null;
    const reason = host.message ? `${host.message}, ` : "";
    return t("machines.staleFrom", { reason, time: readTime(host.summary.readAt, timeZone) });
  }
  if (host.state === "failed") {
    return t("machines.failed", { message: host.message ?? t("machines.unknownError") });
  }
  return t(HOST_STATE_KEYS[host.state]);
}

/** The lines under the header; `hosts` are the selected machines in display order. */
export function machineNotice(
  hosts: readonly HostUsage[],
  merged: MergedUsage,
  timeZone: string,
  t: Translate = english,
): readonly string[] | null {
  if (hosts.length < 2) return null;
  const labels = new Map(hosts.map((host) => [host.serverId, host.label]));
  const parts = [t("machines.counted", { counted: merged.counted.length, total: hosts.length })];
  for (const host of hosts) {
    const status = hostStatusText(host, timeZone, t);
    if (status) parts.push(`${host.label} ${status}`);
  }
  for (const { serverId, provider, duplicateOf } of merged.skipped) {
    parts.push(
      t("machines.skipped", {
        provider: PROVIDER_LABELS[provider],
        machine: labels.get(serverId) ?? serverId,
        duplicate: labels.get(duplicateOf) ?? duplicateOf,
      }),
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
  readonly usage: Answer | undefined;
  /** A counted machine still shows another range's answer. */
  readonly stale: boolean;
  readonly refreshing: boolean;
  readonly error: Error | null;
  /** Selected online machines, the ones a refresh asks again. */
  readonly live: readonly string[];
}

function pageError(
  shown: readonly HostUsage[],
  merged: MergedUsage,
  t: Translate = english,
): Error | null {
  if (merged.summary || shown.some((host) => host.state === "loading")) return null;
  return new Error(shown.find((host) => host.message)?.message ?? t("machines.none"));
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
  t: Translate = english,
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
    error: pageError(shown, merged, t),
    live,
  };
}
