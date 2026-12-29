// Which config directories the accounts of one CLI (Claude or Codex) use on this machine.
import * as NodeFS from "node:fs/promises";
import * as NodePath from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { z } from "zod";

import { paseoHome } from "./paseoHome.js";

/** The parts of the plugin's Paseo API that name the configured providers and their folders. */
export interface ProviderConfigClient {
  readonly config?: {
    get(): Promise<{ readonly config: { readonly providers?: unknown } }>;
  };
  readonly providers?: {
    snapshot(): Promise<{
      readonly entries: readonly {
        readonly provider: string;
        readonly instanceSettings?: { readonly managedDirPath?: string | undefined } | undefined;
      }[];
    }>;
  };
}

export interface HomeSource {
  readonly environment: NodeJS.ProcessEnv;
  readonly home: string;
  readonly paseo?: ProviderConfigClient | undefined;
}

export interface CliFamily {
  /** The built-in provider ID, and ZeroSub's account family. */
  readonly provider: "claude" | "codex";
  readonly variable: "CLAUDE_CONFIG_DIR" | "CODEX_HOME";
  /** The instance setting that holds the folder selection. */
  readonly settingKey: "configDir" | "codexHome";
  readonly defaultDirectory: ".claude" | ".codex";
}

export interface AccountHome {
  readonly dir: string;
  /** False when only API key or token accounts use the directory, so a CLI sign-in there is not theirs. */
  readonly cliLogin: boolean;
  /** The provider ID that selected the directory, else its folder name. */
  readonly label: string;
}

const DirectorySetting = z.discriminatedUnion("mode", [
  z.object({ mode: z.literal("managed") }),
  z.object({ mode: z.literal("custom"), path: z.string().trim().min(1) }),
]);
const InstanceSettings = z.object({
  configDir: DirectorySetting.optional().catch(undefined),
  codexHome: DirectorySetting.optional().catch(undefined),
  credentialSource: z.string().optional().catch(undefined),
});
const Providers = z.record(z.string(), z.unknown());
const Provider = z.object({
  extends: z.string().optional(),
  env: z.record(z.string(), z.unknown()).optional().catch(undefined),
  instanceSettings: InstanceSettings.optional().catch(undefined),
});
type Provider = z.infer<typeof Provider>;

const ZerosubState = z.object({ version: z.literal(1), accounts: z.array(z.unknown()) });
const ZerosubAccount = z.object({
  family: z.string(),
  home: z.string().min(1),
  auth: z.string().optional(),
});

// The daemon reads a new instance's settings after it first answers for them. Not
// `providers.waitForReady`: it also waits for every model catalogue, so one hung provider fails it.
const SNAPSHOT_ATTEMPTS = 20;
const SNAPSHOT_RETRY_MS = 100;

async function configuredProviders(
  paseo: ProviderConfigClient | undefined,
): Promise<ReadonlyMap<string, Provider>> {
  try {
    const raw = (await paseo?.config?.get())?.config.providers;
    return new Map(
      Object.entries(Providers.safeParse(raw).data ?? {}).flatMap(([id, value]) => {
        const provider = Provider.safeParse(value);
        return provider.success ? [[id, provider.data] as const] : [];
      }),
    );
  } catch {
    // A daemon that does not hand out its config still has the default and ZeroSub homes.
    return new Map();
  }
}

async function managedDirectories(
  paseo: ProviderConfigClient | undefined,
  ids: readonly string[],
): Promise<ReadonlyMap<string, string>> {
  const found = new Map<string, string>();
  if (ids.length === 0 || !paseo?.providers) return found;
  try {
    for (let attempt = 1; ; attempt += 1) {
      for (const { provider, instanceSettings } of (await paseo.providers.snapshot()).entries) {
        const dir = instanceSettings?.managedDirPath;
        if (dir) found.set(provider, dir);
      }
      if (attempt === SNAPSHOT_ATTEMPTS || ids.every((id) => found.has(id))) return found;
      await sleep(SNAPSHOT_RETRY_MS);
    }
  } catch {
    return found;
  }
}

/** The provider and its `extends` ancestors, when the chain ends at the family's built-in. */
function lineage(
  providers: ReadonlyMap<string, Provider>,
  id: string,
  family: CliFamily,
): Provider[] | null {
  const seen = new Set<string>();
  const chain: Provider[] = [];
  for (let at: string | undefined = id; at !== undefined && !seen.has(at); ) {
    seen.add(at);
    const provider = providers.get(at);
    if (provider) chain.push(provider);
    if (at === family.provider) return chain;
    at = provider?.extends;
  }
  return null;
}

function envValue(provider: Provider | undefined, variable: string): string | undefined {
  const value = provider?.env?.[variable];
  return typeof value === "string" ? value : undefined;
}

function expandTilde(path: string, home: string): string {
  if (path === "~") return home;
  return path.startsWith("~/") ? NodePath.join(home, path.slice(2)) : path;
}

/**
 * What decides an instance's directory, by Paseo 0.23's precedence: its own env, then its folder
 * setting, then the env it inherits from what it extends. A folder setting is not inherited.
 */
function launchChoice(family: CliFamily, chain: readonly Provider[], provider: Provider) {
  const own = envValue(provider, family.variable)?.trim();
  const inherited = chain
    .map((ancestor) => envValue(ancestor, family.variable))
    .find((value) => value !== undefined)
    ?.trim();
  const credentialSource = provider.instanceSettings?.credentialSource ?? "cli_login";
  return {
    setting: own ? undefined : provider.instanceSettings?.[family.settingKey],
    env: own || inherited,
    cliLogin: credentialSource === "cli_login",
  };
}

/** The directory each configured instance launches its CLI with. */
async function instanceHomes(family: CliFamily, source: HomeSource): Promise<AccountHome[]> {
  const providers = await configuredProviders(source.paseo);
  const instances = [...providers].flatMap(([id, provider]) => {
    const chain = lineage(providers, id, family);
    return chain ? [{ id, ...launchChoice(family, chain, provider) }] : [];
  });
  const managed = await managedDirectories(
    source.paseo,
    instances.filter(({ setting }) => setting?.mode === "managed").map(({ id }) => id),
  );
  const userHome = source.environment["HOME"]?.trim() || source.home;
  return instances.flatMap(({ id, setting, env, cliLogin }) => {
    const dir =
      setting === undefined
        ? env
        : setting.mode === "custom"
          ? expandTilde(setting.path, userHome)
          : managed.get(id);
    return dir ? [{ dir, cliLogin, label: id }] : [];
  });
}

async function zerosubHomes(family: CliFamily, source: HomeSource): Promise<AccountHome[]> {
  const path = NodePath.join(paseoHome(source.environment, source.home), "zerosub", "state.json");
  try {
    const { accounts } = ZerosubState.parse(JSON.parse(await NodeFS.readFile(path, "utf8")));
    return accounts.flatMap((entry) => {
      const account = ZerosubAccount.safeParse(entry).data;
      return account?.family === family.provider
        ? [{ dir: account.home, cliLogin: account.auth !== "api", label: NodePath.basename(account.home) }]
        : [];
    });
  } catch {
    // The file is ZeroSub's internal format: absent or changed, it is not ours to report.
    return [];
  }
}

/**
 * The default home (the daemon's env variable, else under `home`) first, then those of configured
 * Paseo instances and ZeroSub accounts, one entry per real directory.
 */
export async function accountHomes(family: CliFamily, source: HomeSource): Promise<AccountHome[]> {
  const fallback =
    source.environment[family.variable]?.trim() ||
    NodePath.join(source.home, family.defaultDirectory);
  const homes = [
    { dir: fallback, cliLogin: true, label: NodePath.basename(fallback) },
    ...(await instanceHomes(family, source)),
    ...(await zerosubHomes(family, source)),
  ].map((entry) => ({ ...entry, dir: NodePath.resolve(entry.dir) }));
  const targets = await Promise.all(
    homes.map(({ dir }) => NodeFS.realpath(dir).catch(() => dir)),
  );
  return homes.flatMap((entry, index) =>
    targets.indexOf(targets[index]!) === index
      ? [{ ...entry, cliLogin: homes.some((other, at) => other.cliLogin && targets[at] === targets[index]) }]
      : [],
  );
}
