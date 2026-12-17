import type {
  ExternalUsageAccount,
  ExternalUsageSnapshot,
  ExternalUsageSource,
} from "../../shared/externalUsage.js";
import type { ResetCreditOutcome } from "../../shared/resetCredits.js";
import type { UsageProvider } from "../../shared/usage.js";
import {
  sourceLabel,
  type UsageSourceConfig,
  type UsageSourcesSettings,
} from "../../shared/usageSourcesSettings.js";
import { allowedProvidersFor, type UsageAccessRead } from "../usageAccess.js";
import {
  consumeHubResetCredit,
  listHubTargets,
  readHubAccounts,
  readHubTarget,
  type CliproxyHub,
  type FetchLike,
  type HubProviderKind,
} from "./cliproxy.js";
import { readHttpQuotaSource } from "./httpQuota.js";

export type UsageSourcesRead =
  | { readonly status: "ready"; readonly values: UsageSourcesSettings }
  | { readonly status: "invalid"; readonly error: string }
  | { readonly status: "error"; readonly error: string };

export interface ExternalUsageServiceOptions {
  readonly readSettings: () => Promise<UsageSourcesRead>;
  /** Per-provider usage access; absent allows every provider (unit tests and old hosts). */
  readonly readAccess?: () => Promise<UsageAccessRead>;
  readonly now?: () => number;
  readonly fetch?: FetchLike;
  readonly cacheTtlMs?: number;
}

const HUB_PROVIDER_KINDS: readonly HubProviderKind[] = ["claude", "codex", "grok"];
const HUB_PROVIDER_NAMES: Record<HubProviderKind, string> = {
  claude: "Claude",
  codex: "Codex",
  grok: "Grok",
};

function deniedProviderMessage(provider: HubProviderKind): string {
  return `${HUB_PROVIDER_NAMES[provider]} usage access is not allowed.`;
}

export interface HubTargetWithSource {
  readonly sourceId: string;
  readonly sourceLabel: string;
  readonly accountId: string;
  readonly label: string;
  readonly email?: string;
  readonly workspaceId?: string;
  readonly accountIdentity?: string;
}

export interface ExternalUsageService {
  read(refresh?: boolean): Promise<ExternalUsageSnapshot>;
  consumeResetCredit(sourceId: string, accountId: string, creditId: string): Promise<ResetCreditOutcome>;
  discoverHubTargets(provider: HubProviderKind): Promise<readonly HubTargetWithSource[]>;
  fetchHubAccount(
    sourceId: string,
    provider: HubProviderKind,
    accountId: string,
  ): Promise<{ readonly account?: ExternalUsageAccount; readonly error?: string }>;
}

function hubConfig(source: UsageSourceConfig): CliproxyHub {
  return {
    id: source.id,
    url: source.url,
    managementKey: source.managementKey.trim(),
  };
}

function sourceKey(source: UsageSourceConfig): string {
  return `${source.id}\u0000${source.kind}\u0000${source.url}`;
}

/** Keeps a failed account's last good bars, as T3's keepLastGoodReadings does. */
function keepLastGoodAccounts(
  previous: ExternalUsageSource | undefined,
  accounts: readonly ExternalUsageAccount[],
): ExternalUsageAccount[] {
  if (previous === undefined) return [...accounts];
  return accounts.map((account) => {
    if (account.status === "available") return account;
    if (account.email === undefined && account.workspaceId === undefined) return account;
    const last = previous.accounts.find(
      (candidate) =>
        candidate.id === account.id &&
        candidate.provider === account.provider &&
        candidate.status === "available" &&
        candidate.windows.length > 0 &&
        candidate.email === account.email &&
        candidate.workspaceId === account.workspaceId,
    );
    if (last === undefined) return account;
    return {
      ...last,
      ...(account.models ? { models: account.models } : {}),
      ...(account.error ? { error: account.error } : {}),
    };
  });
}

export function createExternalUsageService(
  options: ExternalUsageServiceOptions,
): ExternalUsageService {
  const now = options.now ?? Date.now;
  const fetchImpl: FetchLike = options.fetch ?? ((url, init) => fetch(url, init));
  const ttl = options.cacheTtlMs ?? 60_000;
  let cache: {
    readonly key: string;
    readonly at: number;
    readonly snapshot: ExternalUsageSnapshot;
  } | null = null;
  let lastGood = new Map<string, ExternalUsageSource>();

  async function enabledSources(): Promise<
    | { readonly ok: true; readonly sources: readonly UsageSourceConfig[]; readonly key: string }
    | { readonly ok: false; readonly retry: readonly UsageSourceConfig[]; readonly key: string }
  > {
    let state: UsageSourcesRead;
    try {
      state = await options.readSettings();
    } catch {
      return { ok: false, retry: [], key: "error" };
    }
    if (state.status !== "ready") {
      return { ok: false, retry: [], key: `${state.status}:${state.error}` };
    }
    const sources = state.values.sources.filter((source) => source.enabled);
    const key = JSON.stringify(sources);
    return { ok: true, sources, key };
  }

  function allowedAccounts(
    accounts: readonly ExternalUsageAccount[],
    allowed: ReadonlySet<UsageProvider>,
  ): ExternalUsageAccount[] {
    return accounts.filter((account) => allowed.has(account.provider as UsageProvider));
  }

  async function readSource(
    source: UsageSourceConfig,
    allowed: ReadonlySet<UsageProvider>,
  ): Promise<ExternalUsageSource> {
    const checkedAt = new Date(now()).toISOString();
    const key = sourceKey(source);
    const previous = lastGood.get(key);
    if (source.kind === "http") {
      const result = await readHttpQuotaSource(source, { fetch: fetchImpl, now });
      if (!result.error || !previous || (previous.quotaAccounts?.length ?? 0) === 0) {
        return result;
      }
      // Keep the last successful quota card through a transient outage, with the error shown.
      return { ...previous, checkedAt, error: result.error };
    }
    const label = sourceLabel(source.id, source);
    if (!HUB_PROVIDER_KINDS.some((provider) => allowed.has(provider))) {
      // Access is answered but only non-hub agents are allowed: do not contact the hub at all.
      return { id: source.id, kind: "cliproxy", label, checkedAt, accounts: [] };
    }
    if (!source.managementKey.trim()) {
      return {
        id: source.id,
        kind: "cliproxy",
        label,
        checkedAt,
        accounts: [],
        error: "No management key configured.",
      };
    }
    try {
      const result = await readHubAccounts(hubConfig(source), { fetch: fetchImpl, now }, allowed);
      const accounts = keepLastGoodAccounts(previous, result.accounts);
      return {
        id: source.id,
        kind: "cliproxy",
        label,
        checkedAt,
        accounts,
        ...(result.unreadProviders.length > 0
          ? { unreadProviders: result.unreadProviders }
          : {}),
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : "The hub request failed.";
      const previousAccounts =
        previous === undefined ? [] : allowedAccounts(previous.accounts, allowed);
      // A whole-hub outage keeps the last successful allowed accounts with the error.
      if (previous && previousAccounts.length > 0) {
        return { ...previous, checkedAt, accounts: previousAccounts, error: message };
      }
      return {
        id: source.id,
        kind: "cliproxy",
        label,
        checkedAt,
        accounts: [],
        error: message,
      };
    }
  }

  async function read(refresh = false): Promise<ExternalUsageSnapshot> {
    const allowed = await allowedProvidersFor(options.readAccess);
    // No answer yet (or every agent denied): do not contact hubs or HTTP sources at all.
    if (allowed.size === 0) {
      cache = null;
      lastGood = new Map();
      return { sources: [] };
    }
    const enabled = await enabledSources();
    if (!enabled.ok) {
      // An invalid settings document should not show stale sources.
      cache = null;
      return { sources: [] };
    }
    const allowedKey = [...allowed].sort().join(",");
    const key = `${enabled.key}\u0000${allowedKey}`;
    if (!refresh && cache && cache.key === key && now() - cache.at < ttl) {
      return cache.snapshot;
    }
    const results = await Promise.all(
      enabled.sources.map((source) => readSource(source, allowed)),
    );
    const nextLastGood = new Map<string, ExternalUsageSource>();
    results.forEach((source, index) => {
      if (source.accounts.length > 0 || (source.quotaAccounts?.length ?? 0) > 0) {
        nextLastGood.set(sourceKey(enabled.sources[index]!), source);
      }
    });
    lastGood = nextLastGood;
    const snapshot = { sources: results };
    cache = { key, at: now(), snapshot };
    return snapshot;
  }

  async function consumeResetCredit(
    sourceId: string,
    accountId: string,
    creditId: string,
  ): Promise<ResetCreditOutcome> {
    const allowed = await allowedProvidersFor(options.readAccess);
    if (!allowed.has("codex")) throw new Error(deniedProviderMessage("codex"));
    const enabled = await enabledSources();
    if (!enabled.ok) throw new Error("Could not read hub settings.");
    const config = enabled.sources.find((source) => source.id === sourceId);
    if (!config || config.kind !== "cliproxy") {
      throw new Error("The usage provider source is missing or disabled.");
    }
    if (!config.managementKey.trim()) throw new Error("No management key configured.");
    const outcome = await consumeHubResetCredit(
      hubConfig(config),
      accountId,
      creditId,
      { fetch: fetchImpl, now },
    );
    cache = null;
    return outcome;
  }

  async function discoverHubTargets(
    provider: HubProviderKind,
  ): Promise<readonly HubTargetWithSource[]> {
    const allowed = await allowedProvidersFor(options.readAccess);
    if (!allowed.has(provider)) return [];
    const enabled = await enabledSources();
    if (!enabled.ok) return [];
    const hubs = enabled.sources.filter(
      (source) => source.kind === "cliproxy" && source.managementKey.trim().length > 0,
    );
    const groups = await Promise.all(
      hubs.map(async (source) => {
        const sourceLabelText = sourceLabel(source.id, source);
        try {
          const targets = await listHubTargets(
            hubConfig(source),
            { fetch: fetchImpl, now },
            provider,
          );
          return targets.map((target) => ({
            sourceId: source.id,
            sourceLabel: sourceLabelText,
            accountId: target.id,
            label: target.label,
            ...(target.email ? { email: target.email } : {}),
            ...(target.workspaceId ? { workspaceId: target.workspaceId } : {}),
            ...(target.accountIdentity ? { accountIdentity: target.accountIdentity } : {}),
          }));
        } catch {
          return [];
        }
      }),
    );
    return groups.flat();
  }

  async function fetchHubAccount(
    sourceId: string,
    provider: HubProviderKind,
    accountId: string,
  ): Promise<{ readonly account?: ExternalUsageAccount; readonly error?: string }> {
    const allowed = await allowedProvidersFor(options.readAccess);
    if (!allowed.has(provider)) return { error: deniedProviderMessage(provider) };
    const enabled = await enabledSources();
    if (!enabled.ok) return { error: "Could not read hub settings." };
    const config = enabled.sources.find(
      (source) => source.id === sourceId && source.kind === "cliproxy",
    );
    if (!config) return { error: "The usage provider source is missing or disabled." };
    if (!config.managementKey.trim()) return { error: "No management key configured." };
    try {
      const account = await readHubTarget(
        hubConfig(config),
        { fetch: fetchImpl, now },
        provider,
        accountId,
      );
      return { account };
    } catch (error) {
      return { error: error instanceof Error ? error.message : "The hub request failed." };
    }
  }

  return { read, consumeResetCredit, discoverHubTargets, fetchHubAccount };
}
