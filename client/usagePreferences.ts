// Ported from T3 Code (MIT, Copyright (c) 2026 T3 Tools Inc.):
// apps/web/src/components/usage/usagePagePreferences.ts, kept in device settings.
import { defineSettings } from "@getpaseo/plugin";
import { z } from "zod";
import { QuotaProvider } from "../shared/contracts/quota.js";
import { PROVIDER_ORDER } from "./aggregate.js";
import type { BreakdownView } from "./breakdown.js";
import type { ChartStyle } from "./chart.js";
import {
  type DaypartBoundaries,
  DEFAULT_DAYPARTS,
  isValidDaypartBoundaries,
} from "./dayparts.js";
import { DEFAULT_PAGE_SIZE, type PageSize } from "./pagination.js";
import type { LimitDisplayMode } from "./limits.js";
import type { ScreenFilter } from "./screenFilter.js";
import type { DayRange, UsageRange } from "./window.js";

const Kept = z.array(z.string()).catch([]);
const PageSizeSchema = z
  .union([z.literal(5), z.literal(10), z.literal(20), z.literal(50), z.literal("all")])
  .catch(DEFAULT_PAGE_SIZE);
const HourField = z.number().int().min(0).max(23);
const DaypartsSchema = z
  .object({
    morning: HourField,
    afternoon: HourField,
    evening: HourField,
    night: HourField,
  })
  .refine(isValidDaypartBoundaries)
  .catch(() => DEFAULT_DAYPARTS);

const DayRangeSchema = z
  .object({ start: z.iso.date(), end: z.iso.date() })
  .refine(({ start, end }) => start <= end);

export type LimitsScope = "now" | 7 | 30;
export type { LimitDisplayMode };

const LimitsScopeSchema = z
  .union([z.literal("now"), z.literal(7), z.literal(30)])
  .catch("now");

const noFilter = () => ({ providers: [], machines: [], models: [], projects: [] });

/** Each field falls back on its own, so one bad value never drops the rest. */
export const UsagePreferencesSchema = z
  .object({
    metric: z.enum(["cost", "tokens", "limits"]).catch("cost"),
    range: z.union([z.enum(["24h", "7d", "30d", "90d"]), DayRangeSchema]).catch("24h"),
    customDays: DayRangeSchema.nullable().catch(null),
    limitsScope: LimitsScopeSchema,
    limitDisplayMode: z.enum(["remaining", "used"]).catch("remaining"),
    maskEmails: z.boolean().catch(false),
    pageSize: PageSizeSchema,
    breakdown: z.enum(["model", "project", "activity", "time"]).catch("model"),
    chartStyle: z.enum(["line", "bar"]).catch("line"),
    quotaChartStyle: z.enum(["line", "bar"]).catch("line"),
    dayparts: DaypartsSchema,
    filter: z
      .object({
        providers: z.array(QuotaProvider).catch([]),
        machines: Kept,
        models: Kept,
        projects: Kept,
      })
      .catch(noFilter),
  })
  .catch(() => ({
    metric: "cost" as const,
    range: "24h" as const,
    customDays: null,
    limitsScope: "now" as const,
    limitDisplayMode: "remaining" as const,
    maskEmails: false,
    pageSize: DEFAULT_PAGE_SIZE,
    breakdown: "model" as const,
    chartStyle: "line" as const,
    quotaChartStyle: "line" as const,
    dayparts: DEFAULT_DAYPARTS,
    filter: noFilter(),
  } satisfies UsagePreferences));

export type { BreakdownView, ChartStyle };

export interface UsagePreferences {
  readonly metric: "cost" | "tokens" | "limits";
  readonly range: UsageRange;
  /** The days chosen last, kept while a fixed range is shown. */
  readonly customDays: DayRange | null;
  readonly limitsScope: LimitsScope;
  readonly limitDisplayMode: LimitDisplayMode;
  readonly maskEmails: boolean;
  readonly pageSize: PageSize;
  readonly breakdown: BreakdownView;
  readonly chartStyle: ChartStyle;
  readonly quotaChartStyle: ChartStyle;
  readonly dayparts: DaypartBoundaries;
  readonly filter: ScreenFilter;
}

/**
 * Version 1 stored the values each filter kept; version 2 stores the values it hides, as T3.
 * Providers have a fixed list, so their kept list inverts exactly; the other lists show all again.
 */
export function migratePreferences(values: unknown, fromVersion: number): unknown {
  if (fromVersion >= 2 || typeof values !== "object" || values === null) return values;
  const { filter } = values as { readonly filter?: { readonly providers?: unknown } };
  const kept = Array.isArray(filter?.providers) ? (filter.providers as unknown[]) : [];
  const providers =
    kept.length === 0 ? [] : PROVIDER_ORDER.filter((provider) => !kept.includes(provider));
  return { ...values, filter: { ...noFilter(), providers } };
}

export const USAGE_PREFERENCES = defineSettings({
  id: "usage-page",
  scope: "device",
  version: 2,
  schema: UsagePreferencesSchema,
  migrate: migratePreferences,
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
