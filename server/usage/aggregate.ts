// Ported from T3 Code (MIT, Copyright (c) 2026 T3 Tools Inc.)
// Source: apps/server/src/usage/usageAggregation.ts. Buckets here are local days or local hours
// in the requested zone, cut from one exact [since, until) window.
import type { CategoryCost, UsageBucket, UsageResolution } from "../../shared/contracts/usage.js";
import { cacheSavingsUsd, lookupRate, priceUsage, type RateTable } from "./pricing.js";
import { EMPTY_TOTALS, type UsageRecord } from "./records.js";

const QUARTER_HOUR_MS = 15 * 60 * 1000;
const MAX_CACHED_SLOTS = 20_000;
const MAX_CACHED_LABELERS = 32;
const bucketLabelers = new Map<string, (timestampMs: number) => string>();

function formatBucketParts(
  format: Intl.DateTimeFormat,
  timestampMs: number,
  resolution: UsageResolution,
): string {
  let year = "";
  let month = "";
  let day = "";
  let hour = "";
  for (const part of format.formatToParts(new Date(timestampMs))) {
    if (part.type === "year") year = part.value;
    else if (part.type === "month") month = part.value;
    else if (part.type === "day") day = part.value;
    else if (part.type === "hour") hour = part.value;
  }
  const date = `${year}-${month}-${day}`;
  return resolution === "hour" ? `${date}T${hour}` : date;
}

/**
 * Labels an instant `YYYY-MM-DD` or `YYYY-MM-DDTHH` in `timeZone`. Labels are cached per
 * quarter-hour slot to avoid an Intl call per record; a slot that straddles a label change
 * (a fixed offset that is not a whole hour) is formatted exactly.
 */
export function makeBucketLabeler(
  timeZone: string,
  resolution: UsageResolution,
): (timestampMs: number) => string {
  const cacheKey = `${timeZone}\u0000${resolution}`;
  const existing = bucketLabelers.get(cacheKey);
  if (existing !== undefined) return existing;
  const format = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    ...(resolution === "hour" ? { hour: "2-digit", hourCycle: "h23" } : {}),
  });
  const label = (timestampMs: number) => formatBucketParts(format, timestampMs, resolution);
  const slots = new Map<number, string | null>();
  const labeler = (timestampMs: number) => {
    const slot = Math.floor(timestampMs / QUARTER_HOUR_MS);
    let cached = slots.get(slot);
    if (cached === undefined) {
      if (slots.size >= MAX_CACHED_SLOTS) slots.clear();
      const first = label(slot * QUARTER_HOUR_MS);
      cached = first === label((slot + 1) * QUARTER_HOUR_MS - 1) ? first : null;
      slots.set(slot, cached);
    }
    return cached ?? label(timestampMs);
  };
  if (bucketLabelers.size >= MAX_CACHED_LABELERS) bucketLabelers.clear();
  bucketLabelers.set(cacheKey, labeler);
  return labeler;
}

interface MutableBucket {
  totals: { -readonly [K in keyof UsageBucket["totals"]]: number };
  costUsd: number;
  cacheSavingsUsd: number;
  pricedCachedInputTokens: number;
  fastCostUsd: number;
  ultrafastCostUsd: number;
  speedPremiumUsd: number;
  categoryCostUsd: { -readonly [K in keyof CategoryCost]: number };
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
}

function covers(held: UsageRecord, copy: UsageRecord): boolean {
  const h = held.totals;
  const c = copy.totals;
  return (
    c.uncachedInputTokens <= h.uncachedInputTokens &&
    c.cachedInputTokens <= h.cachedInputTokens &&
    c.cacheCreationTokens <= h.cacheCreationTokens &&
    c.outputTokens <= h.outputTokens &&
    c.reasoningTokens <= h.reasoningTokens &&
    (copy.cacheCreation1hTokens ?? 0) <= (held.cacheCreation1hTokens ?? 0)
  );
}

function maximumTotals(a: UsageRecord["totals"], b: UsageRecord["totals"]): UsageRecord["totals"] {
  return {
    uncachedInputTokens: Math.max(a.uncachedInputTokens, b.uncachedInputTokens),
    cachedInputTokens: Math.max(a.cachedInputTokens, b.cachedInputTokens),
    cacheCreationTokens: Math.max(a.cacheCreationTokens, b.cacheCreationTokens),
    outputTokens: Math.max(a.outputTokens, b.outputTokens),
    reasoningTokens: Math.max(a.reasoningTokens, b.reasoningTokens),
  };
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
  readonly #onCounted: ((record: UsageRecord) => void) | undefined;

  constructor(
    options: AggregateOptions,
    attribution: AttributionLookup = () => ({ project: null, agent: null }),
    /** Gets each counted record once, with its copies merged; keyed ones arrive during `finish()`. */
    onCounted?: (record: UsageRecord) => void,
  ) {
    this.#options = options;
    this.#attribution = attribution;
    this.#onCounted = onCounted;
    this.#label = makeBucketLabeler(options.timeZone, options.resolution);
  }

  /** True when the record counts inside the window; keyed copies merge into the first one. */
  add(input: UsageRecord): boolean {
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

  // Aliases use the target's rate. Only an unpriced target goes through the provider's own rate naming.
  #mapModel(record: UsageRecord): UsageRecord {
    const model = this.#options.modelAliases?.get(record.model);
    if (model === undefined) return record;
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
        pricedCachedInputTokens: 0,
        fastCostUsd: 0,
        ultrafastCostUsd: 0,
        speedPremiumUsd: 0,
        categoryCostUsd: { input: 0, cacheRead: 0, cacheWrite: 0, output: 0 },
        records: 0,
        unpricedRecords: 0,
        unpricedTokens: 0,
      };
      this.#buckets.set(key, bucket);
    }
    return bucket;
  }

  #accumulate(bucket: MutableBucket, record: UsageRecord): void {
    this.#onCounted?.(record);
    const priced = priceUsage(this.#options.rates, record, this.#options.priceOverrides);
    const totals = record.totals;
    bucket.totals.uncachedInputTokens += totals.uncachedInputTokens;
    bucket.totals.cachedInputTokens += totals.cachedInputTokens;
    bucket.totals.cacheCreationTokens += totals.cacheCreationTokens;
    bucket.totals.outputTokens += totals.outputTokens;
    bucket.totals.reasoningTokens += totals.reasoningTokens;
    bucket.costUsd += priced.costUsd;
    if (priced.categoryCostUsd !== null) {
      bucket.categoryCostUsd.input += priced.categoryCostUsd.input;
      bucket.categoryCostUsd.cacheRead += priced.categoryCostUsd.cacheRead;
      bucket.categoryCostUsd.cacheWrite += priced.categoryCostUsd.cacheWrite;
      bucket.categoryCostUsd.output += priced.categoryCostUsd.output;
    }
    if (record.speed === "fast") bucket.fastCostUsd += priced.costUsd;
    if (record.speed === "ultrafast") bucket.ultrafastCostUsd += priced.costUsd;
    bucket.speedPremiumUsd += priced.speedPremiumUsd;
    const savings = cacheSavingsUsd(this.#options.rates, record, this.#options.priceOverrides);
    if (savings !== null) {
      bucket.cacheSavingsUsd += Math.max(0, savings);
      bucket.pricedCachedInputTokens += record.totals.cachedInputTokens;
    }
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
  const fastCostUsd = roundUsd(bucket.fastCostUsd);
  const ultrafastCostUsd = roundUsd(bucket.ultrafastCostUsd);
  const speedPremiumUsd = roundUsd(bucket.speedPremiumUsd);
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
    pricedCachedInputTokens: bucket.pricedCachedInputTokens,
    ...(fastCostUsd === 0 ? {} : { fastCostUsd }),
    ...(ultrafastCostUsd === 0 ? {} : { ultrafastCostUsd }),
    ...(speedPremiumUsd === 0 ? {} : { speedPremiumUsd }),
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
