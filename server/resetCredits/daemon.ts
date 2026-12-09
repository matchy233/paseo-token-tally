import * as NodeFS from "node:fs/promises";
import * as NodeOS from "node:os";

import { execCommand, spawnProcess, terminateProcess } from "@getpaseo/plugin/server";

import {
  claudeLogins,
  claudeUsageReader,
  readClaudeAccounts,
  redeemClaudeResetCreditFor,
  type ClaudeDeps,
} from "./claude.js";
import {
  connectCodexRpc,
  readCodexResetCredits,
  redeemCodexResetCredit,
  type OpenCodexRpc,
} from "./codex.js";
import { claudeHomes, type ProviderConfigClient } from "../claudeHomes.js";
import { createResetCreditService } from "./service.js";

const FALLBACK_CLAUDE_VERSION = "2.1.0";

/**
 * A bare "codex" on Windows goes through cmd.exe and can resolve to npm's codex.cmd, which starts
 * Node and then the real binary: each hop is a console that can flash a window. Starting the .exe
 * with no shell lets Node launch it with CREATE_NO_WINDOW, so no console is made at all.
 */
export function windowlessLaunch(
  name: string,
  platform: NodeJS.Platform,
): { command: string; shell: false } {
  return { command: platform === "win32" ? `${name}.exe` : name, shell: false };
}

async function readText(path: string): Promise<string | null> {
  try {
    return await NodeFS.readFile(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

function runClaudeVersion() {
  const { command, shell } = windowlessLaunch("claude", process.platform);
  return execCommand(command, ["--version"], { timeout: 10_000, shell });
}

function claudeVersion(): () => Promise<string> {
  let version: Promise<string> | undefined;
  return () =>
    (version ??= runClaudeVersion()
      .then(({ stdout }) => /\d+\.\d+\.\d+/.exec(stdout)?.[0] ?? FALLBACK_CLAUDE_VERSION)
      .catch(() => FALLBACK_CLAUDE_VERSION));
}

export const openCodex: OpenCodexRpc = async () => {
  const { command, shell } = windowlessLaunch("codex", process.platform);
  const child = spawnProcess(command, ["app-server"], { stdio: "pipe", env: process.env, shell });
  // A missing binary emits `error` and never closes stdout; end it so pending requests fail.
  child.once("error", () => child.stdout.push(null));
  child.stderr.resume();
  const close = () => terminateProcess(child).catch(() => {});
  try {
    return await connectCodexRpc({ stdin: child.stdin, stdout: child.stdout, close });
  } catch (error) {
    await close();
    throw error;
  }
};

/** Looked up on every call, so a home configured after the daemon started is found. */
async function currentClaudeLogins(paseo: ProviderConfigClient | undefined) {
  const home = NodeOS.homedir();
  return claudeLogins(home, await claudeHomes({ environment: process.env, home, paseo }));
}

export function createDaemonResetCreditService() {
  const claude: ClaudeDeps = {
    platform: process.platform,
    now: Date.now,
    version: claudeVersion(),
    readText,
    fetch: (url, init) => fetch(url, init),
  };
  const usage = claudeUsageReader(claude);
  return createResetCreditService({
    now: Date.now,
    log: (message) => console.warn(message),
    readers: {
      claude: {
        read: async (paseo) => readClaudeAccounts(await currentClaudeLogins(paseo), usage),
        use: async (email, creditId, requestId, paseo) => {
          if (!creditId) throw new Error("Claude needs a reset credit to redeem.");
          const logins = await currentClaudeLogins(paseo);
          return redeemClaudeResetCreditFor(logins, claude, {
            email,
            grantId: creditId,
            requestId,
          }).finally(usage.expire);
        },
      },
      codex: {
        read: async () => {
          const account = await readCodexResetCredits(openCodex);
          return account ? [account] : [];
        },
        use: (_email, _creditId, requestId) => redeemCodexResetCredit(openCodex, requestId),
      },
    },
  });
}
