import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import * as NodeNet from "node:net";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { E2E_PROJECTS, seedSyntheticFixtures } from "./fixtures.js";

const PLUGIN_ID = "token-tally";
const STARTUP_TIMEOUT_SECONDS = 60;
const HTTP_POLL_INTERVAL_MS = 250;
const HTTP_READY_TIMEOUT_MS = 20_000;
const RM_RETRIES = 6;
const RM_RETRY_DELAY_MS = 250;

const SCRUBBED_ENV_KEYS = [
  "CLAUDE_CONFIG_DIR",
  "CODEX_HOME",
  "PI_CODING_AGENT_DIR",
  "OPENCODE_DATA_DIR",
  "OPENCODE_CONFIG_DIR",
  "GROK_HOME",
  "MUSE_HOME",
  "ANTIGRAVITY_HOME",
  "CURSOR_TOKEN",
  "CURSOR_SESSION_TOKEN",
  "PASEO_HOST",
  "PASEO_PORT",
  "PASEO_LISTEN",
  "PASEO_HOME",
] as const;

export interface IsolatedDaemon {
  readonly baseUrl: string;
  readonly cli: string;
  readonly home: string;
  readonly paseoHome: string;
  stop(): Promise<void>;
}

interface CliResult {
  readonly code: number | null;
  readonly stdout: string;
  readonly stderr: string;
}

function quoteWinCmdArg(arg: string): string {
  return `"${arg.replace(/"/g, '\\"')}"`;
}

function spawnCliCommand(
  cli: string,
  args: readonly string[],
  env: NodeJS.ProcessEnv,
): ReturnType<typeof spawn> {
  if (process.platform === "win32" && /\.(cmd|bat)$/i.test(cli)) {
    const commandLine = [quoteWinCmdArg(cli), ...args.map(quoteWinCmdArg)].join(" ");
    return spawn(process.env["ComSpec"] ?? "cmd.exe", ["/d", "/s", "/c", `"${commandLine}"`], {
      env,
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
      windowsVerbatimArguments: true,
    });
  }
  return spawn(cli, [...args], {
    env,
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  });
}

async function runCli(
  cli: string,
  args: readonly string[],
  env: NodeJS.ProcessEnv,
): Promise<CliResult> {
  return new Promise((resolve, reject) => {
    const child = spawnCliCommand(cli, args, env);
    let stdout = "";
    let stderr = "";
    child.stdout?.on("data", (chunk: Buffer) => {
      stdout += chunk.toString("utf8");
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      stderr += chunk.toString("utf8");
    });
    child.on("error", reject);
    child.on("close", (code) => resolve({ code, stdout, stderr }));
  });
}

async function runCliChecked(
  cli: string,
  args: readonly string[],
  env: NodeJS.ProcessEnv,
  label: string,
): Promise<CliResult> {
  const result = await runCli(cli, args, env);
  if (result.code !== 0) {
    throw new Error(
      `${label} failed (exit ${String(result.code)}):\n${result.stderr || result.stdout}`,
    );
  }
  return result;
}

async function allocateFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = NodeNet.createServer();
    server.unref();
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      if (addr === null || typeof addr === "string") {
        server.close(() => reject(new Error("Failed to allocate an ephemeral TCP port.")));
        return;
      }
      const { port } = addr;
      server.close((err) => (err ? reject(err) : resolve(port)));
    });
  });
}

function resolveCliPath(repoRoot: string): string {
  const override = process.env["PASEO_E2E_CLI"]?.trim();
  if (override) return override;
  const binName = process.platform === "win32" ? "paseo.cmd" : "paseo";
  const localBin = NodePath.join(repoRoot, "node_modules", ".bin", binName);
  if (!existsSync(localBin)) {
    throw new Error(`Paseo CLI not found at ${localBin}`);
  }
  return localBin;
}

function buildIsolatedEnv(dirs: {
  readonly tempRoot: string;
  readonly home: string;
  readonly paseoHome: string;
}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const key of SCRUBBED_ENV_KEYS) delete env[key];
  env["HOME"] = dirs.home;
  env["USERPROFILE"] = dirs.home;
  env["PASEO_HOME"] = dirs.paseoHome;
  env["APPDATA"] = NodePath.join(dirs.tempRoot, "appdata");
  env["LOCALAPPDATA"] = NodePath.join(dirs.tempRoot, "localappdata");
  env["XDG_DATA_HOME"] = NodePath.join(dirs.tempRoot, "xdg-data");
  env["XDG_CONFIG_HOME"] = NodePath.join(dirs.tempRoot, "xdg-config");
  return env;
}

async function createTempLayout(tempRoot: string) {
  const home = NodePath.join(tempRoot, "home");
  const paseoHome = NodePath.join(tempRoot, "paseo");
  const extraDirs = ["appdata", "localappdata", "xdg-data", "xdg-config"].map((name) =>
    NodePath.join(tempRoot, name),
  );
  await Promise.all([
    mkdir(home, { recursive: true }),
    mkdir(paseoHome, { recursive: true }),
    ...extraDirs.map((dir) => mkdir(dir, { recursive: true })),
  ]);
  return { home, paseoHome };
}

async function writeDaemonConfig(paseoHome: string, port: number): Promise<void> {
  const config = {
    version: 1,
    daemon: {
      listen: `127.0.0.1:${port}`,
      mcp: { enabled: false },
      usage: { enabled: true },
      relay: { enabled: false },
    },
    pluginsEnabled: true,
    features: {
      webUi: { enabled: true },
    },
  };
  await writeFile(NodePath.join(paseoHome, "config.json"), JSON.stringify(config, null, 2), "utf8");
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitForHttpReady(baseUrl: string): Promise<void> {
  const deadline = Date.now() + HTTP_READY_TIMEOUT_MS;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(baseUrl);
      if (response.ok) return;
    } catch {
      // Daemon HTTP server is still binding.
    }
    await sleep(HTTP_POLL_INTERVAL_MS);
  }
  throw new Error(`Isolated daemon did not become HTTP-ready at ${baseUrl}`);
}

interface PluginListEntry {
  readonly id?: unknown;
  readonly status?: unknown;
  readonly error?: unknown;
}

function isObjectRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function extractPluginEntries(parsed: unknown): readonly PluginListEntry[] {
  if (Array.isArray(parsed)) return parsed.filter(isObjectRecord);
  if (isObjectRecord(parsed) && Array.isArray(parsed["data"])) {
    return parsed["data"].filter(isObjectRecord);
  }
  return [];
}

async function verifyPluginRunning(
  cli: string,
  paseoHome: string,
  env: NodeJS.ProcessEnv,
): Promise<void> {
  const result = await runCliChecked(
    cli,
    ["plugin", "ls", "--json", "--home", paseoHome],
    env,
    "paseo plugin ls",
  );
  const parsed: unknown = JSON.parse(result.stdout);
  const entry = extractPluginEntries(parsed).find((item) => item.id === PLUGIN_ID);
  if (!entry) {
    throw new Error(`Plugin ${PLUGIN_ID} missing from plugin ls output: ${result.stdout}`);
  }
  if (entry.status !== "running" || (typeof entry.error === "string" && entry.error.length > 0)) {
    throw new Error(`Plugin ${PLUGIN_ID} is not healthy: ${JSON.stringify(entry)}`);
  }
}

async function readDaemonPid(paseoHome: string): Promise<number | null> {
  for (const name of ["daemon.pid", "paseo.pid"]) {
    try {
      const raw = (await readFile(NodePath.join(paseoHome, name), "utf8")).trim();
      const pid = Number.parseInt(raw, 10);
      if (Number.isInteger(pid) && pid > 0) return pid;
    } catch {
      // Pid file absent or named differently.
    }
  }
  return null;
}

function killIfAlive(pid: number): void {
  try {
    process.kill(pid, 0);
  } catch {
    return;
  }
  try {
    process.kill(pid, "SIGKILL");
  } catch {
    // Process exited concurrently.
  }
}

async function removeTempRootWithRetry(tempRoot: string): Promise<void> {
  for (let attempt = 0; attempt < RM_RETRIES; attempt += 1) {
    try {
      await rm(tempRoot, { recursive: true, force: true });
      return;
    } catch (error) {
      if (attempt === RM_RETRIES - 1) throw error;
      await sleep(RM_RETRY_DELAY_MS);
    }
  }
}

/**
 * Starts a fully isolated official Paseo daemon with synthetic transcripts and this repository
 * installed as a directory plugin.
 */
export async function startIsolatedDaemon(
  repoRoot = process.cwd(),
): Promise<IsolatedDaemon> {
  const tempRoot = await mkdtemp(NodePath.join(NodeOS.tmpdir(), "token-tally-e2e-"));
  const { home, paseoHome } = await createTempLayout(tempRoot);
  const env = buildIsolatedEnv({ tempRoot, home, paseoHome });
  const cli = resolveCliPath(repoRoot);
  const port = await allocateFreePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  let knownPid: number | null = null;

  const stop = async () => {
    try {
      knownPid ??= await readDaemonPid(paseoHome);
      await runCli(cli, ["daemon", "stop", "--home", paseoHome, "--force"], env).catch(
        () => undefined,
      );
      if (knownPid !== null) killIfAlive(knownPid);
    } finally {
      await removeTempRootWithRetry(tempRoot);
    }
  };

  try {
    await writeDaemonConfig(paseoHome, port);
    await seedSyntheticFixtures({ home, paseoHome });
    await runCliChecked(
      cli,
      ["daemon", "start", "--home", paseoHome, "--timeout", String(STARTUP_TIMEOUT_SECONDS)],
      env,
      "paseo daemon start",
    );
    knownPid = await readDaemonPid(paseoHome);
    await waitForHttpReady(baseUrl);
    await runCliChecked(
      cli,
      [
        "workspace",
        "create",
        "--isolation",
        "local",
        "--path",
        NodePath.join(home, "projects", E2E_PROJECTS.alpha),
        "--title",
        E2E_PROJECTS.alpha,
        "--home",
        paseoHome,
        "--json",
      ],
      env,
      "paseo workspace create",
    );
    await runCliChecked(
      cli,
      ["plugin", "install", repoRoot, "--home", paseoHome, "--json"],
      env,
      "paseo plugin install",
    );
    await verifyPluginRunning(cli, paseoHome, env);
    // Seed the first-open Usage access answer so UI tests exercise the Usage screen directly.
    const settingsDir = NodePath.join(paseoHome, "plugin-settings", PLUGIN_ID);
    await mkdir(settingsDir, { recursive: true });
    await writeFile(
      NodePath.join(settingsDir, "usage-access.json"),
      JSON.stringify({
        version: 1,
        values: {
          answered: true,
          allowed: {
            codex: true,
            claude: true,
            grok: true,
            cursor: true,
            opencode: true,
            antigravity: true,
            pi: true,
            muse: true,
            copilot: true,
            omp: true,
            kilo: true,
            hermes: true,
            lmstudio: true,
          },
        },
      }),
      "utf8",
    );
    return { baseUrl, cli, home, paseoHome, stop };
  } catch (error) {
    await stop();
    throw error;
  }
}
