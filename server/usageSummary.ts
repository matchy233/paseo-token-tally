import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { paseoHome } from "./paseoHome.js";
import { fetchJson } from "./usage/rates.js";
import type { HistorySettingsRead } from "./usage/retention.js";
import type { UsageAccessRead } from "./usageAccess.js";
import {
  createUsageService,
  type FilterSettingsRead,
  type PriceSettingsRead,
  type UsageService,
} from "./usage/service.js";

/** Paseo gives plugins no data directory, so use `$PASEO_HOME/plugin-data/token-tally`. */
export function pluginDataDir(environment: NodeJS.ProcessEnv, home: string): string {
  return NodePath.join(paseoHome(environment, home), "plugin-data", "token-tally");
}

export function createDaemonUsageService(
  readPriceSettings: () => Promise<PriceSettingsRead>,
  readHistorySettings: () => Promise<HistorySettingsRead>,
  readFilterSettings?: () => Promise<FilterSettingsRead>,
  readAccessSettings?: () => Promise<UsageAccessRead>,
): UsageService {
  const home = NodeOS.homedir();
  return createUsageService({
    home,
    environment: process.env,
    dataDir: pluginDataDir(process.env, home),
    fetchJson,
    now: Date.now,
    readPriceSettings,
    readHistorySettings,
    ...(readFilterSettings === undefined ? {} : { readFilterSettings }),
    ...(readAccessSettings === undefined ? {} : { readAccessSettings }),
  });
}
