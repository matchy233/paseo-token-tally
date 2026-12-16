// Device-scoped display preferences mirroring T3's Usage limits thread details item (default off)
// and its show-used switch (default off, like usageLimitsShowUsed).
import { defineSettings, settingsRpc } from "@getpaseo/plugin";
import { z } from "zod";

export const DisplaySettings = z.object({
  /** Show the compact Usage limits card in each chat; mirrors T3's Thread details → Usage limits. */
  threadDetailsUsageLimits: z.boolean().default(false),
  /** Show used percentages instead of remaining percentages on limit bars. */
  showUsedPercentages: z.boolean().default(false),
});
export type DisplaySettings = z.infer<typeof DisplaySettings>;

export const DISPLAY_SETTINGS_ID = "display";

export const displaySettings = defineSettings({
  id: DISPLAY_SETTINGS_ID,
  scope: "device",
  version: 1,
  schema: DisplaySettings,
});

export const displaySettingsRpc = settingsRpc(DISPLAY_SETTINGS_ID);
