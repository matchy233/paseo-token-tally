// Ported from T3 Code (MIT, Copyright (c) 2026 T3 Tools Inc.)
// Source: packages/contracts/src/settings.ts (usageHistoryRetentionDays).
import { defineSettings, settingsRpc } from "@getpaseo/plugin";
import { z } from "zod";

export const DEFAULT_RETENTION_DAYS = 90;

export const HistorySettings = z.object({
  /** Days of saved transcript parses to keep; `null` keeps them all. */
  retentionDays: z.number().int().min(1).nullable().default(DEFAULT_RETENTION_DAYS),
});
export type HistorySettings = z.infer<typeof HistorySettings>;

export const HISTORY_SETTINGS_ID = "history";

export const historySettings = defineSettings({
  id: HISTORY_SETTINGS_ID,
  scope: "host",
  version: 1,
  schema: HistorySettings,
});

/** The daemon serves these for the registered settings: read, write against a revision, reset. */
export const historySettingsRpc = settingsRpc(HISTORY_SETTINGS_ID);
