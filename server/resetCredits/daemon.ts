import * as NodeFS from "node:fs/promises";
import * as NodeOS from "node:os";

import { execCommand, spawnProcess, terminateProcess } from "@getpaseo/plugin/server";

import type { QuotaSnapshotInput } from "../../shared/contracts/quota.js";
import { claudeLogins } from "./claude.js";
import { createClaudeAccounts } from "./claudeAccounts.js";
import { codexEnv, connectCodexRpc, type CodexRpc } from "./codex.js";
import { createCodexAccounts } from "./codexAccounts.js";
import { antigravityHomes } from "../antigravityHomes.js";
import { claudeHomes, type ProviderConfigClient } from "../claudeHomes.js";
import { codexHomes, codexRedemptionHomes } from "../codexHomes.js";
import {
  ANTIGRAVITY_USAGE_TIMEOUT_MS,
  antigravityUsageEnv,
  createAntigravityLimitsReader,
} from "./antigravityLimits.js";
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

async function readKeychain(service: string): Promise<string | null> {
  try {
    const { stdout } = await execCommand(
      "/usr/bin/security",
      ["find-generic-password", "-s", service, "-w"],
      { timeout: 10_000, shell: false },
    );
    return stdout;
  } catch {
    return null;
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

export async function openCodex(home: string): Promise<CodexRpc> {
  const { command, shell } = windowlessLaunch("codex", process.platform);
  const env = codexEnv(process.env, home);
  const child = spawnProcess(command, ["app-server"], { stdio: "pipe", env, shell });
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
}

function codexSource(paseo: ProviderConfigClient | undefined) {
  return { environment: process.env, home: NodeOS.homedir(), paseo };
}

/** Looked up on every call, so a home configured after the daemon started is found. */
async function currentClaudeLogins(paseo: ProviderConfigClient | undefined) {
  const home = NodeOS.homedir();
  return claudeLogins(home, await claudeHomes({ environment: process.env, home, paseo }));
}

async function currentAntigravityHomes(paseo: ProviderConfigClient | undefined) {
  return antigravityHomes({ environment: process.env, home: NodeOS.homedir(), paseo });
}

async function runAntigravityUsage(geminiDir: string): Promise<string> {
  const { command, shell } = windowlessLaunch("agy", process.platform);
  const { stdout } = await execCommand(command, [`--gemini_dir=${geminiDir}`, "usage", "--json"], {
    timeout: ANTIGRAVITY_USAGE_TIMEOUT_MS,
    maxBuffer: 1024 * 1024,
    shell,
    env: antigravityUsageEnv(process.env),
  });
  return stdout;
}

export function createDaemonAccountServices(options?: {
  readonly onQuotaSnapshots?: (snapshots: readonly QuotaSnapshotInput[]) => void;
}) {
  const claude = createClaudeAccounts(
    {
      platform: process.platform,
      now: Date.now,
      version: claudeVersion(),
      readText,
      readKeychain,
      fetch: (url, init) => fetch(url, init),
    },
    currentClaudeLogins,
  );
  const antigravityLimits = createAntigravityLimitsReader(
    {
      now: Date.now,
      readText,
      runUsage: runAntigravityUsage,
    },
    currentAntigravityHomes,
  );
  const codex = createCodexAccounts({
    homes: (paseo) => codexHomes(codexSource(paseo)),
    redemptionHomes: (paseo) => codexRedemptionHomes(codexSource(paseo)),
    open: openCodex,
    now: Date.now,
    log: (message) => console.warn(message),
    onQuotaSnapshots: options?.onQuotaSnapshots,
  });
  const resetCredits = createResetCreditService({
    now: Date.now,
    log: (message) => console.warn(message),
    readers: { claude: claude.resetCredits, codex },
  });
  return { resetCredits, claudeLimits: claude.limits, antigravityLimits };
}
