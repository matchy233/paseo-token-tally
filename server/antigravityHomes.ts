// Which Antigravity `--gemini_dir` directories this daemon's agents use.
import * as NodeFS from "node:fs/promises";
import * as NodePath from "node:path";
import { z } from "zod";

import {
  configuredProviders,
  distinctDirectories,
  type HomeSource,
  lineage,
  zerosubAccounts,
} from "./instanceHomes.js";
import { nonEmptyString, parseObject } from "./json.js";

export interface AntigravityHome {
  readonly geminiDir: string;
  readonly isDefault: boolean;
}

const Provider = z.object({
  extends: z.string().optional(),
  command: z.array(z.string()).optional(),
});
const ZerosubAccount = z.object({
  family: z.literal("antigravity"),
  home: z.string().min(1),
});

function expandHome(raw: string, home: string): string {
  const path = raw.trim();
  if (path === "~") return home;
  return /^~[\\/]/.test(path) ? NodePath.join(home, path.slice(2)) : path;
}

/** Extracts `--gemini_dir=<path>` or `--gemini_dir <path>` (also hyphenated) from a command array. */
export function geminiDirFromCommand(
  command: readonly string[] = [],
  home: string,
): string | undefined {
  const dirs = command.flatMap((arg, index) => {
    const flag = /^--gemini[_-]dir(?:=(.+))?$/.exec(arg);
    return flag ? (flag[1] ?? command[index + 1] ?? []) : [];
  });
  const dir = dirs.find((path) => path.trim());
  return dir && expandHome(dir, home);
}

/** The `--gemini_dir` of a ZeroSub account, unless it signs in through a gateway. */
async function zerosubGeminiDir(accountHome: string): Promise<string[]> {
  const gateway = await NodeFS.readFile(
    NodePath.join(accountHome, "zerosub-gateway.json"),
    "utf8",
  ).then(parseObject, () => null);
  if (nonEmptyString(gateway?.["key"])) return [];
  const hasOwnCli = await NodeFS.lstat(NodePath.join(accountHome, "antigravity-cli")).then(
    (stats) => stats.isDirectory(),
    () => false,
  );
  return [hasOwnCli ? accountHome : NodePath.join(accountHome, ".gemini")];
}

/**
 * The default `~/.gemini` directory, any `--gemini_dir` configured on Paseo providers or what they
 * extend, and the managed Antigravity homes from the zerosub plugin.
 */
export async function antigravityHomes(source: HomeSource): Promise<AntigravityHome[]> {
  const { home, paseo } = source;
  const { providers } = await configuredProviders(paseo, Provider);
  const configured = [...providers.keys()].flatMap((id) => {
    const commands = lineage(providers, id).map((ancestor) => providers.get(ancestor)?.command);
    return commands.map((command) => geminiDirFromCommand(command, home)).find(Boolean) ?? [];
  });
  const { accounts } = await zerosubAccounts(source);
  const managed = await Promise.all(
    accounts.flatMap((entry) => {
      const account = ZerosubAccount.safeParse(entry).data;
      return account ? zerosubGeminiDir(expandHome(account.home, home)) : [];
    }),
  );
  const [first, ...others] = await distinctDirectories(
    [NodePath.join(home, ".gemini"), ...configured, ...managed.flat()].map((dir) => ({
      dir: NodePath.resolve(dir),
    })),
  );
  return [
    { geminiDir: first!.dir, isDefault: true },
    ...others.map(({ dir }) => ({ geminiDir: dir, isDefault: false })),
  ];
}
