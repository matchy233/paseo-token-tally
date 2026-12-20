// Ported from T3 Code (MIT, Copyright (c) 2026 T3 Tools Inc.)
// Source: apps/server/src/usage/usageAggregation.ts. Buckets here are local days or local hours
// in the requested zone, cut from one exact [since, until) window.
import { canonicalModel } from "../../shared/modelNames.js";
import type { CategoryCost, UsageBucket, UsageResolution } from "../../shared/usage.js";
import {
  keepsUsageRecord,
  type UsageModelFilter,
} from "../../shared/usageFilterSettings.js";
import { cacheSavingsUsd, lookupRate, priceUsage, type RateTable } from "./pricing.js";
import { EMPTY_TOTALS, type UsageRecord } from "./records.js";

const QUARTER_HOUR_MS = 15 * 60 * 1000;

/**
 * Labels an instant `YYYY-MM-DD` or `YYYY-MM-DDTHH` in `timeZone`. Labels are cached per
 * quarter-hour slot to avoid an Intl call per record; a slot that straddles a label change
 * (a fixed offset that is not a whole hour) is formatted exactly.
 */
export function makeBucketLabeler(
  timeZone: string,
  resolution: UsageResolution,
): (timestampMs: number) => string {
  const format = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    ...(resolution === "hour" ? { hour: "2-digit", hourCycle: "h23" } : {}),
  });
  const label = (timestampMs: number) => {
    const parts = Object.fromEntries(
      format.formatToParts(new Date(timestampMs)).map((part) => [part.type, part.value]),
    );
    const day = `${parts["year"]}-${parts["month"]}-${parts["day"]}`;
    return resolution === "hour" ? `${day}T${parts["hour"]}` : day;
  };
  const slots = new Map<number, string | null>();
  return (timestampMs) => {
    const slot = Math.floor(timestampMs / QUARTER_HOUR_MS);
    let cached = slots.get(slot);
    if (cached === undefined) {
      const first = label(slot * QUARTER_HOUR_MS);
      cached = first === label((slot + 1) * QUARTER_HOUR_MS - 1) ? first : null;
      slots.set(slot, cached);
    }
    return cached ?? label(timestampMs);
  };
}

interface MutableBucket {
  totals: { -readonly [K in keyof UsageBucket["totals"]]: number };
  costUsd: number;
  cacheSavingsUsd: number;
  categoryCostUsd: { -readonly [K in keyof CategoryCost]: number };
  fastCostUsd: number;
  ultrafastCostUsd: number;
  speedPremiumUsd: number;
  records: number;
  unpricedRecords: number;
  unpricedTokens: number;
}

export interface Attribution {
  readonly project: string | null;
  readonly agent: string | null;
}

export type AttributionLookup = (record: UsageRecord) => Attribution;

export interface AggregateOptions {
  readonly timeZone: string;
  readonly resolution: UsageResolution;
  /** Inclusive. */
  readonly sinceMs: number;
  /** Exclusive. */
  readonly untilMs: number;
  readonly rates: RateTable;
  readonly priceOverrides?: RateTable;
  /** From `resolveModelAliases`. Mapped records bucket and price as their target. */
  readonly modelAliases?: ReadonlyMap<string, string>;
  readonly rateModel?: (provider: UsageRecord["provider"], model: string) => string | undefined;
  /** Applied to original model IDs before aliases map them. */
  readonly modelFilter?: UsageModelFilter;
}

function covers(held: UsageRecord, copy: UsageRecord): boolean {
  const channels = Object.keys(held.totals) as (keyof UsageRecord["totals"])[];
  return (
    channels.every((channel) => copy.totals[channel] <= held.totals[channel]) &&
    (copy.cacheCreation1hTokens ?? 0) <= (held.cacheCreation1hTokens ?? 0)
  );
}

function maximumTotals(a: UsageRecord["totals"], b: UsageRecord["totals"]): UsageRecord["totals"] {
  const channels = Object.keys(a) as (keyof UsageRecord["totals"])[];
  return Object.fromEntries(
    channels.map((channel) => [channel, Math.max(a[channel], b[channel])]),
  ) as UsageRecord["totals"];
}

function maximumCost(a: number | null, b: number | null): number | null {
  return a === null || b === null ? (a ?? b) : Math.max(a, b);
}

function addsNothing(
  held: UsageRecord,
  copy: UsageRecord,
  modelCalls: number,
  reportedCostUsd: number | null,
): boolean {
  return (
    covers(held, copy) &&
    modelCalls <= (held.modelCalls ?? 0) &&
    reportedCostUsd === held.reportedCostUsd
  );
}

/**
 * Partial copies share a billed message's key: keep each token channel's maximum and the larger
 * reported cost, and the first copy's time, model, session and speed so it stays in its bucket.
 */
export function mergeUsageCopies(held: UsageRecord, copy: UsageRecord): UsageRecord {
  const reportedCostUsd = maximumCost(held.reportedCostUsd, copy.reportedCostUsd);
  const modelCalls = Math.max(held.modelCalls ?? 0, copy.modelCalls ?? 0);
  if (addsNothing(held, copy, modelCalls, reportedCostUsd)) return held;
  const cacheCreation1hTokens = Math.max(
    held.cacheCreation1hTokens ?? 0,
    copy.cacheCreation1hTokens ?? 0,
  );
  return {
    ...held,
    ...(cacheCreation1hTokens > 0 ? { cacheCreation1hTokens } : {}),
    ...(modelCalls > 1 ? { modelCalls } : {}),
    totals: maximumTotals(held.totals, copy.totals),
    reportedCostUsd,
  };
}

interface Contribution {
  record: UsageRecord;
  /** Null when the first copy fell outside the window. */
  readonly bucket: MutableBucket | null;
}

const SEPARATOR = "\u0000";

/** Deduplicates across the whole scan; Claude copies records into resumed/forked transcripts. */
export class UsageAggregator {
  readonly #buckets = new Map<string, MutableBucket>();
  readonly #seen = new Map<string, Contribution>();
  readonly #label: (timestampMs: number) => string;
  readonly #options: AggregateOptions;
  readonly #attribution: AttributionLookup;

  constructor(
    options: AggregateOptions,
    attribution: AttributionLookup = () => ({ project: null, agent: null }),
  ) {
    this.#options = options;
    this.#attribution = attribution;
    this.#label = makeBucketLabeler(options.timeZone, options.resolution);
  }

  /** True when the record counts inside the window; keyed copies merge into the first one. */
  add(input: UsageRecord): boolean {
    if (!keepsUsageRecord(this.#options.modelFilter, input)) return false;
    const record = this.#mapModel(input);
    if (record.dedupeKey !== null) {
      const held = this.#seen.get(record.dedupeKey);
      if (held !== undefined) {
        if (held.bucket !== null) held.record = mergeUsageCopies(held.record, record);
        return false;
      }
    }
    const inWindow =
      record.timestampMs >= this.#options.sinceMs && record.timestampMs < this.#options.untilMs;
    const bucket = inWindow ? this.#bucketFor(record) : null;
    // A keyed copy outside the window still claims its key, so a later copy is not counted.
    if (record.dedupeKey !== null) this.#seen.set(record.dedupeKey, { record, bucket });
    if (bucket === null) return false;
    // Keyed usage is counted in finish(), once all its copies are merged.
    if (record.dedupeKey === null) this.#accumulate(bucket, record);
    return true;
  }

  // Built-in normalization combines provider-prefixed and effort/variant slugs; explicit aliases
  // still win and use the target's rate. Only an unpriced alias target goes through the
  // provider's own rate naming.
  #mapModel(record: UsageRecord): UsageRecord {
    const canonical = canonicalModel(record.provider, record.model);
    const aliased =
      this.#options.modelAliases?.get(record.model) ??
      this.#options.modelAliases?.get(canonical);
    if (aliased === undefined || aliased === canonical) {
      if (canonical === record.model) return record;
      // Keep the raw slug as a rate fallback: preview and snapshot names can be listed while
      // their canonical family name is not (or vice versa).
      const rateModel =
        record.rateModel ??
        (lookupRate(this.#options.rates, record.model) === null ? undefined : record.model);
      const mapped = { ...record, model: canonical, sourceModel: record.model };
      return rateModel === undefined ? mapped : { ...mapped, rateModel };
    }
    const model = aliased;
    if (model === record.model) return record;
    const { rateModel: _rateModel, ...rest } = record;
    const rateModel =
      lookupRate(this.#options.rates, model) === null
        ? this.#options.rateModel?.(record.provider, model)
        : undefined;
    return rateModel === undefined ? { ...rest, model } : { ...rest, model, rateModel };
  }

  #bucketFor(record: UsageRecord): MutableBucket {
    const { project, agent } = this.#attribution(record);
    const key = [
      this.#label(record.timestampMs),
      record.provider,
      record.model,
      project ?? "",
      agent ?? "",
    ].join(SEPARATOR);
    let bucket = this.#buckets.get(key);
    if (bucket === undefined) {
      bucket = {
        totals: { ...EMPTY_TOTALS },
        costUsd: 0,
        cacheSavingsUsd: 0,
        categoryCostUsd: { input: 0, cacheRead: 0, cacheWrite: 0, output: 0 },
        fastCostUsd: 0,
        ultrafastCostUsd: 0,
        speedPremiumUsd: 0,
        records: 0,
        unpricedRecords: 0,
        unpricedTokens: 0,
      };
      this.#buckets.set(key, bucket);
    }
    return bucket;
  }

  #accumulate(bucket: MutableBucket, record: UsageRecord): void {
    const priced = priceUsage(this.#options.rates, record, this.#options.priceOverrides);
    for (const key of Object.keys(bucket.totals) as (keyof MutableBucket["totals"])[]) {
      bucket.totals[key] += record.totals[key];
    }
    bucket.costUsd += priced.costUsd;
    if (record.speed === "fast") bucket.fastCostUsd += priced.costUsd;
    else if (record.speed === "ultrafast") bucket.ultrafastCostUsd += priced.costUsd;
    bucket.speedPremiumUsd += priced.speedPremiumUsd;
    if (priced.categoryCostUsd !== null) {
      for (const key of Object.keys(bucket.categoryCostUsd) as (keyof CategoryCost)[]) {
        bucket.categoryCostUsd[key] += priced.categoryCostUsd[key];
      }
    }
    bucket.cacheSavingsUsd += Math.max(
      0,
      cacheSavingsUsd(this.#options.rates, record, this.#options.priceOverrides),
    );
    bucket.records += 1;
    if (priced.costSource === "unpriced") {
      bucket.unpricedRecords += 1;
      bucket.unpricedTokens +=
        record.totals.uncachedInputTokens +
        record.totals.cachedInputTokens +
        record.totals.cacheCreationTokens +
        record.totals.outputTokens;
    }
  }

  finish(): UsageBucket[] {
    for (const { record, bucket } of this.#seen.values()) {
      if (bucket !== null) this.#accumulate(bucket, record);
    }
    this.#seen.clear();
    return [...this.#buckets]
      .map(([key, bucket]) => finishedBucket(key, bucket))
      .sort(compareBuckets);
  }
}

function roundUsd(value: number): number {
  return Math.round(value * 1e6) / 1e6;
}

function finishedBucket(key: string, bucket: MutableBucket): UsageBucket {
  const [label = "", provider = "", model = "", project = "", agent = ""] =
    key.split(SEPARATOR);
  const category = bucket.categoryCostUsd;
  return {
    bucket: label,
    provider: provider as UsageBucket["provider"],
    model,
    project: project || null,
    agent: agent || null,
    totals: { ...bucket.totals },
    costUsd: bucket.costUsd,
    categoryCostUsd: {
      input: roundUsd(category.input),
      cacheRead: roundUsd(category.cacheRead),
      cacheWrite: roundUsd(category.cacheWrite),
      output: roundUsd(category.output),
    },
    cacheSavingsUsd: bucket.cacheSavingsUsd,
    ...(bucket.fastCostUsd === 0 ? {} : { fastCostUsd: roundUsd(bucket.fastCostUsd) }),
    ...(bucket.ultrafastCostUsd === 0
      ? {}
      : { ultrafastCostUsd: roundUsd(bucket.ultrafastCostUsd) }),
    ...(bucket.speedPremiumUsd === 0
      ? {}
      : { speedPremiumUsd: roundUsd(bucket.speedPremiumUsd) }),
    records: bucket.records,
    unpricedRecords: bucket.unpricedRecords,
    unpricedTokens: bucket.unpricedTokens,
  };
}

function compareBuckets(a: UsageBucket, b: UsageBucket): number {
  return (
    a.bucket.localeCompare(b.bucket) ||
    a.provider.localeCompare(b.provider) ||
    a.model.localeCompare(b.model) ||
    (a.project ?? "").localeCompare(b.project ?? "") ||
    (a.agent ?? "").localeCompare(b.agent ?? "")
  );
}
