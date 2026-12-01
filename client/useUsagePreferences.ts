import { useSettings } from "@getpaseo/plugin/client";
import { useEffect, useState } from "react";
import {
  readPreferences,
  samePreferences,
  USAGE_PREFERENCES,
  UsagePreferencesSchema,
  type UsagePreferences,
} from "./usagePreferences.js";

const DEFAULTS = readPreferences(undefined);

/**
 * The screen's metric, window and filter on this device. Changes apply at once; the save follows
 * and retries against each new revision until the stored copy matches.
 */
export function useUsagePreferences() {
  const settings = useSettings(USAGE_PREFERENCES);
  const stored = settings.status === "ready" ? readPreferences(settings.values) : null;
  const [local, setLocal] = useState<UsagePreferences | null>(null);
  const preferences = local ?? stored ?? DEFAULTS;
  const writable = settings.status === "ready" || settings.status === "invalid";
  const revision = writable ? settings.revision : null;
  const behind = local !== null && (stored === null || !samePreferences(local, stored));
  useEffect(() => {
    if (local !== null && behind && revision !== null && !settings.saving) {
      void settings.save(UsagePreferencesSchema.parse(local), revision);
    }
    // `settings` is a new object each render; listing it would save on every render.
  }, [behind, revision, local, settings.saving]);
  const update = (patch: Partial<UsagePreferences>) => setLocal({ ...preferences, ...patch });
  return { preferences, update };
}
