// Which config directories the accounts of one CLI (Claude or Codex) use on this machine.
import * as NodeFS from "node:fs/promises";
import * as NodePath from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { z } from "zod";

import { errorCode, realPath } from "./files.js";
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

const Text = z.string().optional();
const Group = z.record(z.string(), z.unknown());
const DirectorySetting = z.discriminatedUnion("mode", [
  z.object({ mode: z.literal("managed") }),
  z.object({ mode: z.literal("custom"), path: z.string().trim().min(1) }),
]);
const Instance = z.object({
  extends: Text,
  env: z.unknown().optional(),
  instanceSettings: z.unknown().optional(),
});

const ZerosubState = z.object({ version: z.literal(1), accounts: z.array(z.unknown()) });
const ZerosubEntry = z.object({ family: z.string() });
// A null home is the CLI's own login, which the default directory covers.
const ZerosubAccount = z.object({ home: z.string().min(1).nullable(), auth: Text });

// The daemon reads a new instance's settings after it first answers for them. Not
// `providers.waitForReady`: it also waits for every model catalogue, so one hung provider fails it.
const SNAPSHOT_ATTEMPTS = 20;
const SNAPSHOT_RETRY_MS = 100;

/** The configured providers that `schema` reads, by ID. `complete` is false when there may be more. */
export async function configuredProviders<T>(
  paseo: ProviderConfigClient | undefined,
  schema: z.ZodType<T>,
): Promise<{ providers: ReadonlyMap<string, T>; complete: boolean }> {
  const providers = new Map<string, T>();
  try {
    const response = await paseo?.config?.get();
    if (!response) return { providers, complete: false };
    const { providers: configured = {} } = response.config;
    const record = Group.safeParse(configured);
    let complete = record.success;
    for (const [id, raw] of Object.entries(record.data ?? {})) {
      const provider = schema.safeParse(raw);
      if (provider.success) providers.set(id, provider.data);
      else complete = false;
    }
    return { providers, complete };
  } catch {
    // A daemon that does not hand out its config still has the default and ZeroSub homes.
    return { providers, complete: false };
  }
}

/** The IDs from `id` up its `extends` chain. */
export function lineage(
  providers: ReadonlyMap<string, { readonly extends?: string | undefined }>,
  id: string,
): string[] {
  const chain = new Set<string>();
  for (let at: string | undefined = id; at !== undefined && !chain.has(at);) {
    chain.add(at);
    at = providers.get(at)?.extends;
  }
  return [...chain];
}

/**
 * ZeroSub's managed accounts. Its state file is an internal format: when it is absent or changed,
 * everything else goes on without it.
 */
export async function zerosubAccounts({ environment, home }: HomeSource) {
  const path = NodePath.join(paseoHome(environment, home), "zerosub", "state.json");
  try {
    const { accounts } = ZerosubState.parse(JSON.parse(await NodeFS.readFile(path, "utf8")));
    return { accounts, complete: true };
  } catch (error) {
    return { accounts: [], complete: errorCode(error) === "ENOENT" };
  }
}

/** The first of the entries that name the same real directory, merged with the later ones. */
export async function distinctDirectories<T extends { readonly dir: string }>(
  entries: readonly T[],
  merge = (first: T, _later: T) => first,
): Promise<T[]> {
  const targets = await Promise.all(entries.map(({ dir }) => realPath(dir)));
  const found = new Map<string, T>();
  for (const [index, entry] of entries.entries()) {
    const first = found.get(targets[index]!);
    found.set(targets[index]!, first ? merge(first, entry) : entry);
  }
  return [...found.values()];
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

function expandTilde(path: string, home: string): string {
  if (path === "~") return home;
  return path.startsWith("~/") ? NodePath.join(home, path.slice(2)) : path;
}

/** The fields that can move an instance's directory. One that cannot be read counts as absent. */
function launchFields(family: CliFamily, { env, instanceSettings }: z.infer<typeof Instance>) {
  let readable = true;
  const read = <T>(schema: z.ZodType<T>, value: unknown): T | undefined => {
    const { success, data } = schema.optional().safeParse(value);
    readable &&= success;
    return data;
  };
  const settings = read(Group, instanceSettings);
  const fields = {
    env: read(Text, read(Group, env)?.[family.variable]),
    setting: read(DirectorySetting, settings?.[family.settingKey]),
    cliLogin: (read(Text, settings?.["credentialSource"]) ?? "cli_login") === "cli_login",
  };
  return { ...fields, readable };
}

/**
 * The directory each configured instance launches its CLI with, by Paseo 0.23's precedence: its own
 * env, then its folder setting, then the env it inherits from what it extends. A folder setting is
 * not inherited.
 */
async function instanceHomes(family: CliFamily, source: HomeSource): Promise<DiscoveredHomes> {
  const { providers, complete } = await configuredProviders(source.paseo, Instance);
  const fields = new Map([...providers].map(([id, raw]) => [id, launchFields(family, raw)]));
  const instances = [...fields].flatMap(([id, { env, setting, cliLogin }]) => {
    const ids = lineage(providers, id);
    if (!ids.includes(family.provider)) return [];
    const chain = ids
      .slice(0, ids.indexOf(family.provider) + 1)
      .flatMap((ancestor) => fields.get(ancestor) ?? []);
    const inherited = chain.find((ancestor) => ancestor.env !== undefined)?.env?.trim();
    return [
      {
        id,
        cliLogin,
        env: inherited,
        setting: env?.trim() ? undefined : setting,
        readable: chain.every((ancestor) => ancestor.readable),
      },
    ];
  });
  const managed = await managedDirectories(
    source.paseo,
    instances.filter(({ setting }) => setting?.mode === "managed").map(({ id }) => id),
  );
  const userHome = source.environment["HOME"]?.trim() || source.home;
  const homes = instances.flatMap(({ id, setting, env, cliLogin }) => {
    const custom = setting?.mode === "custom" ? expandTilde(setting.path, userHome) : undefined;
    const dir = setting === undefined ? env : (custom ?? managed.get(id));
    return dir ? [{ dir, cliLogin, label: id }] : [];
  });
  return {
    homes,
    // Where an API key instance points does not matter to anyone's CLI sign-in.
    complete:
      complete &&
      instances.every(
        ({ id, readable, setting, cliLogin }) =>
          !cliLogin || (readable && (setting?.mode !== "managed" || managed.has(id))),
      ),
  };
}

async function zerosubHomes(family: CliFamily, source: HomeSource): Promise<DiscoveredHomes> {
  let { accounts, complete } = await zerosubAccounts(source);
  const homes = accounts.flatMap((entry) => {
    const owner = ZerosubEntry.safeParse(entry).data?.family;
    const account = ZerosubAccount.safeParse(entry).data;
    if (owner === undefined || (owner === family.provider && !account)) complete = false;
    if (owner !== family.provider || !account?.home) return [];
    const { home: dir, auth } = account;
    return [{ dir, cliLogin: auth !== "api", label: NodePath.basename(dir) }];
  });
  return { homes, complete };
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
  return {
    homes: await distinctDirectories(homes, (first, later) => ({
      ...first,
      cliLogin: first.cliLogin || later.cliLogin,
    })),
    complete: instances.complete && zerosub.complete,
  };
}
