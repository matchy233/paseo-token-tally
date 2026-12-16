import type { PluginPaseoApi } from "@getpaseo/plugin/client";
import { getPaseoClient, useHosts, usePaseo, useRpc } from "@getpaseo/plugin/client";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo } from "react";
import { listClaudeLoginLimits } from "../shared/claudeLimits.js";
import { listResetCredits } from "../shared/resetCredits.js";
import { listExternalUsage } from "../shared/externalUsage.js";
import { knownProvider, PROVIDER_LABELS } from "./aggregate.js";
import { externalUsageView, type ExternalQuotaSource } from "./externalUsage.js";
import { type LimitsReader, limitsReader, type LimitsReading } from "./limitsReader.js";
import { isHubBridgeUsage, normalizeSourceUsage, type ProviderUsage } from "./usageReports.js";
import { KEEP_MS } from "./useMachineUsage.js";

export interface LimitsQuery extends LimitsReading {
  /** Machines or readers that failed while others still answered. */
  readonly notices?: readonly string[];
  /** HTTP quota sources, shown as their own cards below the pooled provider cards. */
  readonly quotas?: readonly ExternalQuotaSource[];
}

interface HostEntry {
  readonly serverId: string;
  readonly label: string;
  readonly status: string;
}

interface HostSource {
  readonly host: HostEntry;
  readonly local: boolean;
  readonly reader: LimitsReader | undefined;
  readonly error?: string;
}

function remoteReader(serverId: string): LimitsReader | undefined {
  if (typeof getPaseoClient !== "function") return undefined;
  try {
    const client = getPaseoClient(serverId);
    return limitsReader(client as unknown as Partial<PluginPaseoApi>);
  } catch {
    return undefined;
  }
}

function annotate(
  host: { readonly serverId: string; readonly label: string },
  providers: readonly ProviderUsage[],
): ProviderUsage[] {
  return providers.map((usage) => ({
    ...normalizeSourceUsage(usage),
    hostId: host.serverId,
    hostLabel: host.label,
    hostLabels: [host.label],
  }));
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function useLimitHosts(host: { id: string; label: string }): readonly HostEntry[] {
  const listed = useHosts();
  return useMemo(() => {
    const merged = new Map<string, HostEntry>();
    for (const entry of listed) {
      merged.set(entry.serverId, { serverId: entry.serverId, label: entry.label, status: entry.status });
    }
    if (!merged.has(host.id)) {
      merged.set(host.id, { serverId: host.id, label: host.label, status: "online" });
    }
    return [...merged.values()]
      .filter(
        (entry) =>
          entry.serverId === host.id ||
          (typeof getPaseoClient === "function" && entry.status === "online"),
      )
      .sort(
        (left, right) =>
          Number(right.serverId === host.id) - Number(left.serverId === host.id) ||
          left.label.localeCompare(right.label),
      );
  }, [listed, host.id, host.label]);
}

/**
 * Every connected machine's limits, pooled by provider on the Limits tab. The selected host uses
 * the app's usage API; other online hosts borrow their Paseo connection through getPaseoClient.
 */
export function useLimitsData(
  host: { id: string; label: string },
  onLimits: boolean,
  enabled: boolean,
  accessKey = "",
) {
  const paseo = usePaseo();
  const readLocal = limitsReader(paseo);
  const listExternal = useRpc(listExternalUsage);
  const queryClient = useQueryClient();
  const hosts = useLimitHosts(host);
  const limitsKey = ["usage-reports", host.id, accessKey] as const;

  const sources = useMemo((): HostSource[] => {
    const localReader = readLocal;
    return hosts.map((entry) => {
      if (entry.serverId === host.id) {
        return { host: entry, local: true, reader: localReader };
      }
      const reader = remoteReader(entry.serverId);
      return reader === undefined
        ? {
            host: entry,
            local: false,
            reader: undefined,
            error: `${entry.label}: usage limits could not be read.`,
          }
        : { host: entry, local: false, reader };
    });
  }, [hosts, host.id, readLocal]);
  const unavailable = !readLocal;

  const fetchLimits = async (
    forceRefresh: boolean,
    onPartial: (reading: LimitsQuery) => void,
  ): Promise<LimitsQuery> => {
    const partial = new Map<string, ProviderUsage[]>();
    const emit = () =>
      onPartial({
        providers: sources.flatMap((source) => partial.get(source.host.serverId) ?? []),
        now: Date.now(),
      });
    const externalPromise = Promise.resolve()
      .then(() => listExternal({ refresh: forceRefresh }))
      .then((snapshot) => ({ snapshot, error: undefined as unknown }))
      .catch((error: unknown) => ({ snapshot: undefined, error }));
    const results = await Promise.all(
      sources.map(async (source) => {
        if (source.reader === undefined) {
          return { source, reading: undefined, error: source.error };
        }
        // The selected host's hub accounts come from usage.external directly; Paseo's bridged copies
        // are only needed for remote hosts, where cross-host plugin RPC is unavailable.
        const keepForHost = (providers: readonly ProviderUsage[]) =>
          source.local ? providers.filter((usage) => !isHubBridgeUsage(usage)) : providers;
        try {
          const reading = await source.reader(forceRefresh, (part) => {
            partial.set(source.host.serverId, annotate(source.host, keepForHost(part.providers)));
            emit();
          });
          const providers = annotate(source.host, keepForHost(reading.providers));
          partial.set(source.host.serverId, providers);
          emit();
          return { source, reading: { ...reading, providers }, error: undefined };
        } catch (error) {
          return { source, reading: undefined, error: `${source.host.label}: ${errorText(error)}` };
        }
      }),
    );
    const external = await externalPromise;
    const externalView = external.snapshot ? externalUsageView(external.snapshot) : null;
    const providers = [
      ...results.flatMap((result) => result.reading?.providers ?? []),
      ...(externalView
        ? annotate({ serverId: host.id, label: host.label }, externalView.providers)
        : []),
    ];
    const notices = [
      ...results.flatMap((result) => (result.error ? [result.error] : [])),
      ...(externalView?.notices ?? []),
      ...(external.error ? [`Usage providers: ${errorText(external.error)}`] : []),
    ];
    return {
      providers,
      now: Date.now(),
      ...(notices.length === 0 ? {} : { notices }),
      ...(externalView && externalView.quotas.length > 0 ? { quotas: externalView.quotas } : {}),
    };
  };
  const mergePartial = (partial: LimitsQuery) => {
    // Keep already answered hosts and add any noticed failures from the last complete read.
    const previous = queryClient.getQueryData<LimitsQuery>(limitsKey);
    queryClient.setQueryData<LimitsQuery>(limitsKey, {
      ...partial,
      ...(previous?.notices ? { notices: previous.notices } : {}),
      ...(previous?.quotas ? { quotas: previous.quotas } : {}),
    });
  };

  const limits = useQuery({
    queryKey: limitsKey,
    queryFn: () => fetchLimits(false, mergePartial),
    staleTime: 60_000,
    gcTime: KEEP_MS,
    enabled: onLimits && enabled && !unavailable,
  });
  const refreshLimits = useMutation({
    mutationFn: () => fetchLimits(true, mergePartial),
    onSuccess: (data) => queryClient.setQueryData(limitsKey, data),
  });
  // Banked resets come from this plugin's daemon; the limits show without them while they load.
  const listCredits = useRpc(listResetCredits);
  const credits = useQuery({
    queryKey: ["reset-credits", accessKey],
    queryFn: () => listCredits({}),
    staleTime: 60_000,
    gcTime: KEEP_MS,
    enabled: onLimits && enabled && !unavailable,
  });
  // Accounts Paseo does not read. A host on an older plugin has no such RPC and shows none.
  const listLogins = useRpc(listClaudeLoginLimits);
  const logins = useQuery({
    queryKey: ["claude-logins", accessKey],
    queryFn: () => listLogins({}),
    staleTime: 60_000,
    gcTime: KEEP_MS,
    enabled: onLimits && enabled && !unavailable,
    retry: false,
  });
  return {
    unavailable,
    limits: limits.data,
    credits: credits.data,
    logins: logins.data?.accounts,
    notices: limits.data?.notices ?? [],
    quotas: limits.data?.quotas ?? [],
    refreshing:
      limits.isFetching || refreshLimits.isPending || credits.isFetching || logins.isFetching,
    error: limits.error ?? refreshLimits.error,
    refresh: () => {
      if (unavailable) return;
      refreshLimits.mutate();
      void credits.refetch();
      void logins.refetch();
    },
  };
}
