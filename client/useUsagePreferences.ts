import { useSettings } from "@getpaseo/plugin/client";
import { useEffect, useState } from "react";
import {
  pendingSave,
  readPreferences,
  storedPreferences,
  USAGE_PREFERENCES,
  type UsagePreferences,
} from "./usagePreferences.js";

const DEFAULTS = readPreferences(undefined);

/**
 * The screen's metric, window and filter on this device. Changes apply at once; the save follows
 * and retries against each new revision until the stored copy matches.
 */
export function useUsagePreferences() {
  const settings = useSettings(USAGE_PREFERENCES);
  const [local, setLocal] = useState<UsagePreferences | null>(null);
  const preferences = local ?? storedPreferences(settings) ?? DEFAULTS;
  const pending = pendingSave(local, settings);
  useEffect(() => {
    if (pending && !settings.saving) void settings.save(pending.values, pending.revision);
    // `settings` and `pending` are new objects each render; listing them would save every render.
  }, [local, pending?.revision, settings.saving]);
  const update = (patch: Partial<UsagePreferences>) => setLocal({ ...preferences, ...patch });
  return { preferences, update };
}
