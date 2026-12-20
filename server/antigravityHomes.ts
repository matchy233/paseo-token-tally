// Which Antigravity `--gemini_dir` directories this daemon's agents use.
import * as NodeFS from "node:fs/promises";
import * as NodePath from "node:path";
import { z } from "zod";

import type { ProviderConfigClient } from "./claudeHomes.js";
import { paseoHome } from "./paseoHome.js";

export interface AntigravityHome {
  readonly geminiDir: string;
  readonly isDefault: boolean;
}

const Providers = z.record(z.string(), z.unknown());
const Provider = z.object({
  extends: z.string().optional(),
  command: z.array(z.string()).optional(),
});
type Provider = z.infer<typeof Provider>;

const ZerosubState = z.object({ version: z.literal(1), accounts: z.array(z.unknown()) });
const ZerosubAntigravityAccount = z.object({
  family: z.literal("antigravity"),
  home: z.string().min(1),
});
const GatewayConfig = z.object({ key: z.string().min(1) });

function expandHome(raw: string, home: string): string {
  const trimmed = raw.trim();
  if (trimmed === "~") return home;
  if (trimmed.startsWith("~/") || trimmed.startsWith("~\\")) {
    return NodePath.join(home, trimmed.slice(2));
  }
  return trimmed;
}

/** Extracts `--gemini_dir=<path>` or `--gemini_dir <path>` (also hyphenated) from a command array. */
export function geminiDirFromCommand(
  command: readonly string[] | undefined,
  home: string,
): string | undefined {
  if (!command || command.length === 0) return undefined;
  for (let i = 0; i < command.length; i += 1) {
    const arg = command[i]!;
    const inline = /^--gemini[_-]dir=(.+)$/.exec(arg);
    if (inline?.[1]?.trim()) return expandHome(inline[1], home);
    if ((arg === "--gemini_dir" || arg === "--gemini-dir") && command[i + 1]?.trim()) {
      return expandHome(command[i + 1]!, home);
    }
  }
  return undefined;
}

function parsedEntries(providers: unknown): ReadonlyMap<string, Provider> {
  const entries = Object.entries(Providers.safeParse(providers).data ?? {});
  return new Map(
    entries.flatMap(([id, value]) => {
      const provider = Provider.safeParse(value);
      return provider.success ? [[id, provider.data] as const] : [];
    }),
  );
}

/** `--gemini_dir` configured on a provider or its `extends` ancestors. */
function launchGeminiDir(
  providers: ReadonlyMap<string, Provider>,
  id: string,
  home: string,
): string | undefined {
  const seen = new Set<string>();
  for (let at: string | undefined = id; at !== undefined && !seen.has(at); ) {
    seen.add(at);
    const provider = providers.get(at);
    const dir = geminiDirFromCommand(provider?.command, home);
    if (dir) return dir;
    at = provider?.extends;
  }
  return undefined;
}

async function providerGeminiDirs(
  paseo: ProviderConfigClient | undefined,
  home: string,
): Promise<string[]> {
  try {
    const providers = parsedEntries((await paseo?.config?.get())?.config.providers);
    return [...providers.keys()].flatMap((id) => launchGeminiDir(providers, id, home) ?? []);
  } catch {
    return [];
  }
}

async function isGatewayHome(accountHome: string): Promise<boolean> {
  try {
    const raw = await NodeFS.readFile(NodePath.join(accountHome, "zerosub-gateway.json"), "utf8");
    return GatewayConfig.safeParse(JSON.parse(raw)).success;
  } catch {
    return false;
  }
}

async function resolveZerosubGeminiDir(accountHome: string): Promise<string> {
  const ownCli = await NodeFS.lstat(NodePath.join(accountHome, "antigravity-cli")).then(
    (stat) => stat.isDirectory(),
    () => false,
  );
  return ownCli ? accountHome : NodePath.join(accountHome, ".gemini");
}

async function zerosubGeminiDirs(
  environment: NodeJS.ProcessEnv,
  home: string,
): Promise<string[]> {
  const path = NodePath.join(paseoHome(environment, home), "zerosub", "state.json");
  try {
    const { accounts } = ZerosubState.parse(JSON.parse(await NodeFS.readFile(path, "utf8")));
    const homes = accounts.flatMap(
      (entry) => ZerosubAntigravityAccount.safeParse(entry).data?.home ?? [],
    );
    const resolved = await Promise.all(
      homes.map(async (accountHome) => {
        const expanded = expandHome(accountHome, home);
        if (await isGatewayHome(expanded)) return null;
        return resolveZerosubGeminiDir(expanded);
      }),
    );
    return resolved.filter((dir): dir is string => dir !== null);
  } catch {
    return [];
  }
}

async function distinctHomes(entries: readonly AntigravityHome[]): Promise<AntigravityHome[]> {
  const targets = await Promise.all(
    entries.map((entry) => NodeFS.realpath(entry.geminiDir).catch(() => entry.geminiDir)),
  );
  return entries.filter((_, index) => targets.indexOf(targets[index]!) === index);
}

/**
 * The default `~/.gemini` directory, any `--gemini_dir` configured on Paseo providers, and the
 * managed Antigravity homes from the zerosub plugin.
 */
export async function antigravityHomes(source: {
  readonly environment: NodeJS.ProcessEnv;
  readonly home: string;
  readonly paseo?: ProviderConfigClient | undefined;
}): Promise<AntigravityHome[]> {
  const { environment, home } = source;
  const defaultDir = NodePath.resolve(NodePath.join(home, ".gemini"));
  const extraDirs = [
    ...(await providerGeminiDirs(source.paseo, home)),
    ...(await zerosubGeminiDirs(environment, home)),
  ].map((dir) => NodePath.resolve(dir));
  const entries: AntigravityHome[] = [
    { geminiDir: defaultDir, isDefault: true },
    ...extraDirs.map((geminiDir) => ({ geminiDir, isDefault: false })),
  ];
  return distinctHomes(entries);
}
