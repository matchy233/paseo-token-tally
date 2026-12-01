// Ported from T3 Code (MIT, Copyright (c) 2026 T3 Tools Inc.):
// apps/web/src/components/usage/usagePagePreferences.ts, kept in device settings.
import { defineSettings } from "@getpaseo/plugin";
import { z } from "zod";
import { UsageProvider } from "../shared/usage.js";
import type { ScreenFilter } from "./screenFilter.js";
import type { UsageRange } from "./window.js";

const Kept = z.array(z.string()).catch([]);

const noFilter = () => ({ providers: [], machines: [], models: [], projects: [], agents: [] });

/** Each field falls back on its own, so one bad value never drops the rest. */
export const UsagePreferencesSchema = z
  .object({
    metric: z.enum(["cost", "tokens", "limits"]).catch("cost"),
    range: z.enum(["24h", "7d", "30d", "90d"]).catch("24h"),
    filter: z
      .object({
        providers: z.array(UsageProvider).catch([]),
        machines: Kept,
        models: Kept,
        projects: Kept,
        agents: Kept,
      })
      .catch(noFilter),
  })
  .catch(() => ({ metric: "cost" as const, range: "24h" as const, filter: noFilter() }));

export interface UsagePreferences {
  readonly metric: "cost" | "tokens" | "limits";
  readonly range: UsageRange;
  readonly filter: ScreenFilter;
}

export const USAGE_PREFERENCES = defineSettings({
  id: "usage-page",
  scope: "device",
  version: 1,
  schema: UsagePreferencesSchema,
});

export function readPreferences(values: unknown): UsagePreferences {
  return UsagePreferencesSchema.parse(values);
}

export function samePreferences(left: UsagePreferences, right: UsagePreferences): boolean {
  return JSON.stringify(readPreferences(left)) === JSON.stringify(readPreferences(right));
}

/** The parts of the device setting's state that decide what the screen shows and saves. */
export type StoredView =
  | { readonly status: "loading" }
  | { readonly status: "error" }
  | { readonly status: "invalid"; readonly revision: string }
  | { readonly status: "ready"; readonly values: unknown; readonly revision: string };

export function storedPreferences(view: StoredView): UsagePreferences | null {
  return view.status === "ready" ? readPreferences(view.values) : null;
}

export interface PendingSave {
  readonly values: z.output<typeof UsagePreferencesSchema>;
  readonly revision: string;
}

/** What to write so the stored copy matches the screen, or null when nothing needs writing. */
export function pendingSave(local: UsagePreferences | null, view: StoredView): PendingSave | null {
  if (local === null || view.status === "loading" || view.status === "error") return null;
  const stored = storedPreferences(view);
  if (stored !== null && samePreferences(local, stored)) return null;
  return { values: UsagePreferencesSchema.parse(local), revision: view.revision };
}
