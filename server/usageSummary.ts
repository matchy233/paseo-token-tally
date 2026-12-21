import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { paseoHome } from "./paseoHome.js";
import { fetchJson } from "./usage/rates.js";
import type { HistorySettingsRead } from "./usage/retention.js";
import {
  createUsageService,
  type PriceSettingsRead,
  type UsageService,
} from "./usage/service.js";

/** Paseo gives plugins no data directory, so use `$PASEO_HOME/plugin-data/token-tally`. */
export function pluginDataDir(environment: NodeJS.ProcessEnv, home: string): string {
  return NodePath.join(paseoHome(environment, home), "plugin-data", "token-tally");
}

/** The plugin saves its agent listing here so a reader outside the daemon can name agents. */
export function agentDirectoryFile(dataDir: string): string {
  return NodePath.join(dataDir, "agent-directory.json");
}

export function createDaemonUsageService(
  readPriceSettings: () => Promise<PriceSettingsRead>,
  readHistorySettings: () => Promise<HistorySettingsRead>,
): UsageService {
  const home = NodeOS.homedir();
  const dataDir = pluginDataDir(process.env, home);
  return createUsageService({
    home,
    environment: process.env,
    dataDir,
    agentDirectoryFile: agentDirectoryFile(dataDir),
    fetchJson,
    now: Date.now,
    readPriceSettings,
    readHistorySettings,
  });
}
