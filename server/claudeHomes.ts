// Which Claude config directories this daemon's agents use.
import * as NodeFS from "node:fs/promises";
import * as NodePath from "node:path";
import { z } from "zod";

import { paseoHome } from "./paseoHome.js";

/** The part of the plugin's Paseo API that names the configured providers. */
export interface ProviderConfigClient {
  readonly config?: {
    get(): Promise<{ readonly config: { readonly providers?: unknown } }>;
  };
}

const Providers = z.record(z.string(), z.unknown());
const Provider = z.object({
  extends: z.string().optional(),
  env: z.object({ CLAUDE_CONFIG_DIR: z.string().optional() }).optional(),
});
type Provider = z.infer<typeof Provider>;

const ZerosubState = z.object({ version: z.literal(1), accounts: z.array(z.unknown()) });
const ZerosubClaudeAccount = z.object({ family: z.literal("claude"), home: z.string().min(1) });

function parsedEntries(providers: unknown): ReadonlyMap<string, Provider> {
  const entries = Object.entries(Providers.safeParse(providers).data ?? {});
  return new Map(
    entries.flatMap(([id, value]) => {
      const provider = Provider.safeParse(value);
      return provider.success ? [[id, provider.data] as const] : [];
    }),
  );
}

/** The `CLAUDE_CONFIG_DIR` provider `id` launches Claude with, its own env over its parents'. */
function launchHome(providers: ReadonlyMap<string, Provider>, id: string): string | undefined {
  const seen = new Set<string>();
  let configured: string | undefined;
  for (let at: string | undefined = id; at !== undefined && !seen.has(at); ) {
    seen.add(at);
    const provider = providers.get(at);
    configured ??= provider?.env?.CLAUDE_CONFIG_DIR;
    if (at === "claude") return configured?.trim() || undefined;
    at = provider?.extends;
  }
  return undefined;
}

async function providerHomes(paseo: ProviderConfigClient | undefined): Promise<string[]> {
  try {
    const providers = parsedEntries((await paseo?.config?.get())?.config.providers);
    return [...providers.keys()].flatMap((id) => launchHome(providers, id) ?? []);
  } catch {
    // A daemon that does not hand out its config still has the default and zerosub homes.
    return [];
  }
}

async function zerosubHomes(environment: NodeJS.ProcessEnv, home: string): Promise<string[]> {
  const path = NodePath.join(paseoHome(environment, home), "zerosub", "state.json");
  try {
    const { accounts } = ZerosubState.parse(JSON.parse(await NodeFS.readFile(path, "utf8")));
    return accounts.flatMap((entry) => ZerosubClaudeAccount.safeParse(entry).data?.home ?? []);
  } catch {
    // The file is zerosub's internal format: absent or changed, it is not ours to report.
    return [];
  }
}

/** Keeps the first spelling of each directory, so the default home stays recognisable. */
async function distinctDirectories(dirs: readonly string[]): Promise<string[]> {
  const targets = await Promise.all(dirs.map((dir) => NodeFS.realpath(dir).catch(() => dir)));
  return dirs.filter((_, index) => targets.indexOf(targets[index]!) === index);
}

/**
 * The default home (`$CLAUDE_CONFIG_DIR`, else `~/.claude`), the homes Paseo providers extending
 * Claude point at, and the homes the zerosub plugin signs accounts in to.
 */
export async function claudeHomes(source: {
  readonly environment: NodeJS.ProcessEnv;
  readonly home: string;
  readonly paseo?: ProviderConfigClient | undefined;
}): Promise<string[]> {
  const { environment, home } = source;
  const dirs = [
    environment["CLAUDE_CONFIG_DIR"]?.trim() || NodePath.join(home, ".claude"),
    ...(await providerHomes(source.paseo)),
    ...(await zerosubHomes(environment, home)),
  ];
  return distinctDirectories(dirs.map((dir) => NodePath.resolve(dir)));
}
