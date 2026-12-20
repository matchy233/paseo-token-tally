// Ported from T3 Code (MIT, Copyright (c) 2026 T3 Tools Inc.)
// Source: packages/contracts/src/settings.ts (usageHistoryRetentionDays).
import { defineSettings, settingsRpc } from "@getpaseo/plugin";
import { DEFAULT_RETENTION_DAYS, HistorySettings } from "./contracts/settings.js";

export { DEFAULT_RETENTION_DAYS, HistorySettings };

export const HISTORY_SETTINGS_ID = "history";

export const historySettings = defineSettings({
  id: HISTORY_SETTINGS_ID,
  scope: "host",
  version: 1,
  schema: HistorySettings,
});

/** The daemon serves these for the registered settings: read, write against a revision, reset. */
export const historySettingsRpc = settingsRpc(HISTORY_SETTINGS_ID);
