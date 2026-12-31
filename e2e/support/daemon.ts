import { exec } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { type AddressInfo, createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { expect } from "@playwright/test";
import { E2E_PROJECTS, seedUsage } from "./fixtures.js";

const isWindows = process.platform === "win32";
/** Variables that would lead the daemon to logins and sessions of this computer. */
const OF_AGENTS =
  /^(ANTHROPIC|ANTIGRAVITY|CLAUDE|CODEX|COPILOT|CURSOR|GEMINI|GROK|KILO|MISTRAL|MUSE|OMP|OPENAI|OPENCODE|PASEO|PI)_/i;
const FOLDERS = {
  HOME: "home",
  USERPROFILE: "home",
  PASEO_HOME: "paseo",
  APPDATA: "appdata",
  LOCALAPPDATA: "localappdata",
  XDG_DATA_HOME: "xdg-data",
  XDG_CONFIG_HOME: "xdg-config",
};

const run = promisify(exec);
const quote = (text: string) =>
  isWindows ? `"${text.replaceAll('"', '\\"')}"` : `'${text.replaceAll("'", `'\\''`)}'`;

async function freePort() {
  const server = createServer().listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address() as AddressInfo;
  await once(server.close(), "close");
  return port;
}

export interface IsolatedDaemon {
  readonly baseUrl: string;
  stop(): Promise<void>;
}

/** A Paseo daemon with this repository as a plugin that knows only the usage seeded for it. */
export async function startIsolatedDaemon(repository = process.cwd()): Promise<IsolatedDaemon> {
  const root = await mkdtemp(join(tmpdir(), "token-tally-e2e-"));
  const env = { ...process.env };
  for (const name of Object.keys(env)) if (OF_AGENTS.test(name)) delete env[name];
  for (const [name, folder] of Object.entries(FOLDERS)) {
    env[name] = join(root, folder);
    await mkdir(join(root, folder), { recursive: true });
  }
  const [home, paseoHome] = [join(root, FOLDERS.HOME), join(root, FOLDERS.PASEO_HOME)];
  const cli =
    process.env["PASEO_E2E_CLI"]?.trim() ||
    join(repository, "node_modules", ".bin", isWindows ? "paseo.cmd" : "paseo");
  const paseo = async (...args: string[]) => {
    const command = [cli, ...args, "--home", paseoHome].map(quote).join(" ");
    return (await run(command, { env, windowsHide: true })).stdout;
  };
  const stop = async () => {
    await paseo("daemon", "stop", "--force").catch(() => undefined);
    // Windows keeps the files of a process for a moment after it ended.
    await rm(root, { recursive: true, force: true, maxRetries: 6, retryDelay: 250 });
  };

  try {
    await seedUsage(home, paseoHome);
    const listen = `127.0.0.1:${await freePort()}`;
    const config = {
      version: 1,
      daemon: {
        listen,
        mcp: { enabled: false },
        usage: { enabled: true },
        relay: { enabled: false },
      },
      pluginsEnabled: true,
      features: { webUi: { enabled: true } },
    };
    await writeFile(join(paseoHome, "config.json"), JSON.stringify(config));
    await paseo("daemon", "start", "--timeout", "60");
    const baseUrl = `http://${listen}`;
    await expect(async () => expect((await fetch(baseUrl)).ok).toBe(true)).toPass({
      timeout: 20_000,
    });
    const { alpha } = E2E_PROJECTS;
    const path = join(home, "projects", alpha);
    await paseo("workspace", "create", "--isolation", "local", "--path", path, "--title", alpha);
    await paseo("plugin", "install", repository);
    const plugins: unknown = JSON.parse(await paseo("plugin", "ls", "--json"));
    expect(plugins).toMatchObject([{ id: "token-tally", status: "running" }]);
    return { baseUrl, stop };
  } catch (error) {
    await stop();
    throw error;
  }
}
