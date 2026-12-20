import { defineSettings, settingsRpc } from "@getpaseo/plugin";
import { DEFAULT_LIMITS_SETTINGS, LimitsSettings } from "./contracts/settings.js";

export { DEFAULT_LIMITS_SETTINGS, LimitsSettings };

export const LIMITS_SETTINGS_ID = "limits";

export const limitsSettings = defineSettings({
  id: LIMITS_SETTINGS_ID,
  scope: "host",
  version: 1,
  schema: LimitsSettings,
});

/** The daemon serves these for the registered settings: read, write against a revision, reset. */
export const limitsSettingsRpc = settingsRpc(LIMITS_SETTINGS_ID);
