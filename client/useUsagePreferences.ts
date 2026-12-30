import { useSettings } from "@getpaseo/plugin/client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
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
  const revision = "revision" in settings ? settings.revision : null;
  // `settings` is a new object each render; its status and revision say when the stored copy changes.
  const stored = useMemo(() => storedPreferences(settings), [settings.status, revision]);
  const [local, setLocal] = useState<UsagePreferences | null>(null);
  const preferences = local ?? stored ?? DEFAULTS;
  const pending = pendingSave(local, settings);
  useEffect(() => {
    if (pending && !settings.saving) void settings.save(pending.values, pending.revision);
  }, [local, pending?.revision, settings.saving]);
  const shown = useRef(preferences);
  shown.current = preferences;
  const update = useCallback((patch: Partial<UsagePreferences>) => {
    shown.current = { ...shown.current, ...patch };
    setLocal(shown.current);
  }, []);
  return { preferences, update };
}
