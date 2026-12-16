// Ported from T3 Code (MIT, Copyright (c) 2026 T3 Tools Inc.):
// packages/contracts/src/usage.ts (UsageModelSelector, UsageModelFilter) and
// apps/server/src/usage/usageAggregation.ts (keepsUsageRecord, canonicalModelFilter).
import { defineSettings, settingsRpc } from "@getpaseo/plugin";
import { z } from "zod";
import { UsageProvider } from "./usage.js";

/** Matches a provider's original model ID, before usage model aliases apply. */
export const UsageModelSelector = z.object({
  /** Omit to match any provider. */
  provider: UsageProvider.optional(),
  model: z.string().trim().min(1),
});
export type UsageModelSelector = z.infer<typeof UsageModelSelector>;

/** Keeps records matching `include` (all when omitted) and not matching `exclude`. */
export const UsageModelFilter = z.object({
  include: z.array(UsageModelSelector).optional(),
  exclude: z.array(UsageModelSelector).optional(),
});
export type UsageModelFilter = z.infer<typeof UsageModelFilter>;
export const UsageFilterSettingsSchema = UsageModelFilter;

export const USAGE_FILTER_SETTINGS_ID = "usage-filter";

export const usageFilterSettings = defineSettings({
  id: USAGE_FILTER_SETTINGS_ID,
  scope: "host",
  version: 1,
  schema: UsageModelFilter,
});

/** The daemon serves these for the registered settings: read, write against a revision, reset. */
export const usageFilterSettingsRpc = settingsRpc(USAGE_FILTER_SETTINGS_ID);

const selectorKey = (selector: UsageModelSelector) =>
  JSON.stringify([selector.provider ?? null, selector.model]);

const canonicalSelectors = (selectors: readonly UsageModelSelector[]) =>
  [...new Map(selectors.map((selector) => [selectorKey(selector), selector]))]
    // Code-unit order, so hosts in different locales echo the same form.
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([, selector]) => selector);

/** Equal filters get one form, so clients can compare echoed filters. */
export function canonicalModelFilter(
  filter: UsageModelFilter | undefined,
): UsageModelFilter | undefined {
  if (filter === undefined) return undefined;
  const exclude = filter.exclude?.length ? canonicalSelectors(filter.exclude) : undefined;
  if (filter.include === undefined && exclude === undefined) return undefined;
  return {
    ...(filter.include === undefined ? {} : { include: canonicalSelectors(filter.include) }),
    ...(exclude === undefined ? {} : { exclude }),
  };
}

/** Matches original IDs, so an alias cannot pull excluded usage into a kept model. */
export function keepsUsageRecord(
  filter: UsageModelFilter | undefined,
  record: { readonly provider: string; readonly model: string },
): boolean {
  if (filter === undefined) return true;
  const model = record.model.trim();
  const matches = (selector: UsageModelSelector) =>
    selector.model === model &&
    (selector.provider === undefined || selector.provider === record.provider);
  return (filter.include?.some(matches) ?? true) && !(filter.exclude?.some(matches) ?? false);
}
