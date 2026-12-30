// Ported from T3 Code (MIT, Copyright (c) 2026 T3 Tools Inc.):
// apps/web/src/components/usage/usagePagePreferences.ts, kept in device settings.
import { defineSettings } from "@getpaseo/plugin";
import { z } from "zod";
import { QuotaProvider } from "../shared/contracts/quota.js";
import { PROVIDER_ORDER } from "./aggregate.js";
import { DEFAULT_DAYPARTS, isValidDaypartBoundaries } from "./dayparts.js";
import { DEFAULT_PAGE_SIZE, PAGE_SIZES } from "./pagination.js";
import type { ScreenFilter } from "./screenFilter.js";

const Hour = z.number().int().min(0).max(23);
const Days = z
  .object({ start: z.iso.date(), end: z.iso.date() })
  .refine(({ start, end }) => start <= end);
const Style = z.enum(["line", "bar"]).catch("line");
const Names = z.array(z.string()).catch([]);
const Filter = z.object({
  providers: z.array(QuotaProvider).catch([]),
  machines: Names,
  models: Names,
  projects: Names,
});

/** Each field falls back on its own, so one bad value never drops the rest. */
const Fields = z.object({
  metric: z.enum(["cost", "tokens", "limits"]).catch("cost"),
  range: z.union([z.enum(["24h", "7d", "30d", "90d"]), Days]).catch("24h"),
  /** The days chosen last, kept while a fixed range is shown. */
  customDays: Days.nullable().catch(null),
  limitDisplayMode: z.enum(["remaining", "used"]).catch("remaining"),
  maskEmails: z.boolean().catch(false),
  pageSize: z.literal(PAGE_SIZES).catch(DEFAULT_PAGE_SIZE),
  breakdown: z.enum(["model", "project", "activity", "time"]).catch("model"),
  chartStyle: Style,
  quotaChartStyle: Style,
  dayparts: z
    .object({ morning: Hour, afternoon: Hour, evening: Hour, night: Hour })
    .refine(isValidDaypartBoundaries)
    .catch(DEFAULT_DAYPARTS),
  filter: Filter.catch(() => Filter.parse({})),
});

export const UsagePreferencesSchema = Fields.catch(() => Fields.parse({}));

export type UsagePreferences = Readonly<Omit<z.output<typeof Fields>, "filter">> & {
  readonly filter: ScreenFilter;
};

/**
 * Version 1 stored the values each filter kept; version 2 stores the values it hides, as T3.
 * Providers have a fixed list, so their kept list inverts exactly; the other lists show all again.
 */
export function migratePreferences(values: unknown, fromVersion: number): unknown {
  if (fromVersion >= 2 || typeof values !== "object" || values === null) return values;
  const { filter } = values as { readonly filter?: { readonly providers?: unknown } };
  const kept: unknown = filter?.providers;
  const providers =
    Array.isArray(kept) && kept.length > 0
      ? PROVIDER_ORDER.filter((provider) => !kept.includes(provider))
      : [];
  return { ...values, filter: { providers } };
}

export const USAGE_PREFERENCES = defineSettings({
  id: "usage-page",
  scope: "device",
  version: 2,
  schema: UsagePreferencesSchema,
  migrate: migratePreferences,
});

export const readPreferences = (values: unknown): UsagePreferences =>
  UsagePreferencesSchema.parse(values);

/** The parts of the device setting's state that decide what the screen shows and saves. */
export type StoredView =
  | { readonly status: "loading" | "error" }
  | { readonly status: "invalid"; readonly revision: string }
  | { readonly status: "ready"; readonly revision: string; readonly values: unknown };

export const storedPreferences = (view: StoredView): UsagePreferences | null =>
  view.status === "ready" ? readPreferences(view.values) : null;

/** What to write so the stored copy matches the screen, or null when nothing needs writing. */
export function pendingSave(local: UsagePreferences | null, view: StoredView) {
  if (local === null || !("revision" in view)) return null;
  const values = UsagePreferencesSchema.parse(local);
  const stored = storedPreferences(view);
  if (stored && JSON.stringify(stored) === JSON.stringify(values)) return null;
  return { values, revision: view.revision };
}
