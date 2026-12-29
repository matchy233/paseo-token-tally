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

export interface DiscoveredHomes {
  readonly homes: AccountHome[];
  /** False when a configured CLI sign-in may be in a directory that `homes` does not list. */
  readonly complete: boolean;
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
type Provider = z.infer<typeof Provider> & { readonly raw: unknown };

/** The fields that can move a provider's directory, rejecting what `Provider` reads as absent. */
const launchFields = (family: CliFamily) =>
  z.object({
    env: z.object({ [family.variable]: z.string().optional() }).optional(),
    instanceSettings: z
      .object({
        [family.settingKey]: DirectorySetting.optional(),
        credentialSource: z.string().optional(),
      })
      .optional(),
  });

const ZerosubState = z.object({ version: z.literal(1), accounts: z.array(z.unknown()) });
const ZerosubEntry = z.object({ family: z.string() });
// A null home is the CLI's own login, which the default directory covers.
const ZerosubAccount = z.object({
  home: z.string().min(1).nullable(),
  auth: z.string().optional(),
});

// The daemon reads a new instance's settings after it first answers for them. Not
// `providers.waitForReady`: it also waits for every model catalogue, so one hung provider fails it.
const SNAPSHOT_ATTEMPTS = 20;
const SNAPSHOT_RETRY_MS = 100;

async function configuredProviders(
  paseo: ProviderConfigClient | undefined,
): Promise<{ providers: ReadonlyMap<string, Provider>; complete: boolean }> {
  const providers = new Map<string, Provider>();
  try {
    const response = await paseo?.config?.get();
    if (!response) return { providers, complete: false };
    const { providers: configured = {} } = response.config;
    const record = Providers.safeParse(configured);
    let complete = record.success;
    for (const [id, raw] of Object.entries(record.data ?? {})) {
      const provider = Provider.safeParse(raw);
      if (provider.success) providers.set(id, { ...provider.data, raw });
      else complete = false;
    }
    return { providers, complete };
  } catch {
    // A daemon that does not hand out its config still has the default and ZeroSub homes.
    return { providers, complete: false };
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
async function instanceHomes(family: CliFamily, source: HomeSource): Promise<DiscoveredHomes> {
  const configured = await configuredProviders(source.paseo);
  const LaunchFields = launchFields(family);
  const instances = [...configured.providers].flatMap(([id, provider]) => {
    const chain = lineage(configured.providers, id, family);
    if (!chain) return [];
    const readable = chain.every(({ raw }) => LaunchFields.safeParse(raw).success);
    return [{ id, readable, ...launchChoice(family, chain, provider) }];
  });
  const managed = await managedDirectories(
    source.paseo,
    instances.filter(({ setting }) => setting?.mode === "managed").map(({ id }) => id),
  );
  const userHome = source.environment["HOME"]?.trim() || source.home;
  const homes = instances.flatMap(({ id, setting, env, cliLogin }) => {
    const dir =
      setting === undefined
        ? env
        : setting.mode === "custom"
          ? expandTilde(setting.path, userHome)
          : managed.get(id);
    return dir ? [{ dir, cliLogin, label: id }] : [];
  });
  return {
    homes,
    // Where an API key instance points does not matter to anyone's CLI sign-in.
    complete:
      configured.complete &&
      instances.every(
        ({ id, readable, setting, cliLogin }) =>
          !cliLogin || (readable && (setting?.mode !== "managed" || managed.has(id))),
      ),
  };
}

async function zerosubHomes(family: CliFamily, source: HomeSource): Promise<DiscoveredHomes> {
  const path = NodePath.join(paseoHome(source.environment, source.home), "zerosub", "state.json");
  const homes: AccountHome[] = [];
  try {
    const { accounts } = ZerosubState.parse(JSON.parse(await NodeFS.readFile(path, "utf8")));
    let complete = true;
    for (const entry of accounts) {
      const owner = ZerosubEntry.safeParse(entry).data?.family;
      if (owner === undefined) complete = false;
      if (owner !== family.provider) continue;
      const account = ZerosubAccount.safeParse(entry).data;
      if (!account) {
        complete = false;
      } else if (account.home !== null) {
        const { home: dir, auth } = account;
        homes.push({ dir, cliLogin: auth !== "api", label: NodePath.basename(dir) });
      }
    }
    return { homes, complete };
  } catch (error) {
    // The file is ZeroSub's internal format: absent or changed, stats go on without it.
    return { homes, complete: (error as NodeJS.ErrnoException).code === "ENOENT" };
  }
}

/**
 * The default home (the daemon's env variable, else under `home`) first, then those of configured
 * Paseo instances and ZeroSub accounts, one entry per real directory. Sources that cannot be read
 * are skipped and reported through `complete`.
 */
export async function discoverAccountHomes(
  family: CliFamily,
  source: HomeSource,
): Promise<DiscoveredHomes> {
  const fallback =
    source.environment[family.variable]?.trim() ||
    NodePath.join(source.home, family.defaultDirectory);
  const instances = await instanceHomes(family, source);
  const zerosub = await zerosubHomes(family, source);
  const homes = [
    { dir: fallback, cliLogin: true, label: NodePath.basename(fallback) },
    ...instances.homes,
    ...zerosub.homes,
  ].map((entry) => ({ ...entry, dir: NodePath.resolve(entry.dir) }));
  const targets = await Promise.all(
    homes.map(({ dir }) => NodeFS.realpath(dir).catch(() => dir)),
  );
  return {
    homes: homes.flatMap((entry, index) =>
      targets.indexOf(targets[index]!) === index
        ? [{ ...entry, cliLogin: homes.some((other, at) => other.cliLogin && targets[at] === targets[index]) }]
        : [],
    ),
    complete: instances.complete && zerosub.complete,
  };
}

/** Best effort, for history and limits: whatever `discoverAccountHomes` could read. */
export async function accountHomes(family: CliFamily, source: HomeSource): Promise<AccountHome[]> {
  return (await discoverAccountHomes(family, source)).homes;
}
