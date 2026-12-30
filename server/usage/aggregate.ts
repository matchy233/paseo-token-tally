// Ported from T3 Code (MIT, Copyright (c) 2026 T3 Tools Inc.)
// Source: apps/server/src/usage/usageAggregation.ts. Buckets here are local days or local hours
// in the requested zone, cut from one exact [since, until) window.
import type { UsageBucket, UsageProvider, UsageResolution } from "../../shared/contracts/usage.js";
import { cacheSavingsUsd, lookupRate, priceUsage, type RateTable } from "./pricing.js";
import { tokenTotals, totalTokens, type DatedRecord, type UsageRecord } from "./records.js";

const QUARTER_HOUR_MS = 15 * 60 * 1000;
const MAX_CACHED_SLOTS = 20_000;
const MAX_CACHED_LABELERS = 32;
const bucketLabelers = new Map<string, (timestampMs: number) => string>();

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
  const label = (timestampMs: number) => {
    const { year, month, day, hour } = Object.fromEntries(
      format.formatToParts(timestampMs).map(({ type, value }) => [type, value]),
    );
    return `${year}-${month}-${day}${resolution === "hour" ? `T${hour}` : ""}`;
  };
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

export interface Attribution {
  readonly project: string | null;
  readonly agent: string | null;
}

export type AttributionLookup = (record: DatedRecord) => Attribution;

export interface AggregateWindow {
  readonly timeZone: string;
  readonly resolution: UsageResolution;
  /** Inclusive. */
  readonly sinceMs: number;
  /** Exclusive. */
  readonly untilMs: number;
}

interface Group extends Attribution {
  readonly bucket: string;
  readonly provider: UsageProvider;
}

type Names = ReadonlyArray<string | null>;

/** What tells one kind of record's buckets apart, and what they sum. */
interface Counting<R, Own, Tally, Bucket> {
  readonly merge: (held: R, copy: R) => R;
  readonly identify: (record: R) => Own;
  readonly empty: () => Tally;
  readonly count: (tally: Tally, record: R) => void;
  /** Null leaves the bucket out. */
  readonly finished: (group: Group & Own, tally: Tally) => Bucket | null;
}

/** Deduplicates across the whole scan: Claude copies records into resumed and forked transcripts. */
export function createAggregator<
  R extends DatedRecord,
  Own extends Readonly<Record<string, string | null>>,
  Tally,
  Bucket,
>(
  { timeZone, resolution, sinceMs, untilMs }: AggregateWindow,
  counting: Counting<R, Own, Tally, Bucket>,
  attribution: AttributionLookup = () => ({ project: null, agent: null }),
  /** Gets each counted record once, with its copies merged; keyed ones arrive during `finish()`. */
  onCounted?: (record: R) => void,
) {
  const label = makeBucketLabeler(timeZone, resolution);
  // Null for a first copy outside the window, which still claims its key.
  const seen = new Map<string, R | null>();
  const buckets = new Map<string, { names: Names; group: Group & Own; tally: Tally }>();

  function count(record: R): void {
    onCounted?.(record);
    const attributed = attribution(record);
    const project = attributed.project || null;
    const agent = attributed.agent || null;
    const own = counting.identify(record);
    const bucket = label(record.timestampMs);
    const { provider } = record;
    // Their order is the sort order.
    const names: Names = [bucket, provider, ...Object.values(own), project, agent];
    const key = names.join("\u0000");
    let held = buckets.get(key);
    if (held === undefined) {
      const group = { bucket, provider, ...own, project, agent };
      buckets.set(key, (held = { names, group, tally: counting.empty() }));
    }
    counting.count(held.tally, record);
  }

  return {
    /** True when the record counts inside the window; keyed copies merge into the first one. */
    add(record: R): boolean {
      const { timestampMs, dedupeKey } = record;
      const inWindow = timestampMs >= sinceMs && timestampMs < untilMs;
      if (dedupeKey === null) {
        if (inWindow) count(record);
        return inWindow;
      }
      const held = seen.get(dedupeKey);
      if (held === undefined) seen.set(dedupeKey, inWindow ? record : null);
      else if (held !== null) seen.set(dedupeKey, counting.merge(held, record));
      return held === undefined && inWindow;
    },
    finish(): Bucket[] {
      for (const record of seen.values()) if (record !== null) count(record);
      seen.clear();
      return [...buckets.values()]
        .sort((a, b) =>
          a.names.reduce(
            (order, name, i) => order || (name ?? "").localeCompare(b.names[i] ?? ""),
            0,
          ),
        )
        .flatMap(({ group, tally }) => counting.finished(group, tally) ?? []);
    },
  };
}

export const larger = <None extends null | undefined>(a: number | None, b: number | None) =>
  typeof a === "number" && typeof b === "number" ? Math.max(a, b) : (a ?? b);

export function addTo<K extends string>(
  sums: Record<K, number>,
  amounts: Readonly<Record<K, number>>,
): void {
  for (const name in sums) sums[name] += amounts[name];
}

export const nonZero = <K extends string>(amounts: Readonly<Record<K, number>>) =>
  Object.fromEntries(
    Object.entries<number>(amounts).filter(([, amount]) => amount !== 0),
  ) as Partial<Record<K, number>>;

const roundedUsd = <K extends string>(amounts: Readonly<Record<K, number>>) =>
  Object.fromEntries(
    Object.entries<number>(amounts).map(([name, usd]) => [name, Math.round(usd * 1e6) / 1e6]),
  ) as Record<K, number>;

/**
 * Partial copies share a billed message's key: keep each token channel's maximum and the larger
 * reported cost, and the first copy's time, model, session and speed so it stays in its bucket.
 */
export const mergeUsageCopies = (held: UsageRecord, copy: UsageRecord): UsageRecord => ({
  ...held,
  totals: tokenTotals((field) => Math.max(held.totals[field], copy.totals[field])),
  cacheCreation1hTokens: larger(held.cacheCreation1hTokens, copy.cacheCreation1hTokens),
  reportedCostUsd: larger(held.reportedCostUsd, copy.reportedCostUsd),
  modelCalls: larger(held.modelCalls, copy.modelCalls),
});

/** Pass only newline-terminated records: an unterminated tail can still change. */
export function dedupeWithinFile<R extends DatedRecord>(
  records: Iterable<R>,
  merge: (held: R, copy: R) => R,
): R[] {
  const kept = new Map<unknown, R>();
  for (const record of records) {
    const key = record.dedupeKey ?? record;
    const held = kept.get(key);
    kept.set(key, held === undefined ? record : merge(held, record));
  }
  return [...kept.values()];
}

export interface UsageAggregateOptions extends AggregateWindow {
  readonly rates: RateTable;
  readonly priceOverrides?: RateTable;
  /** From `resolveModelAliases`. Mapped records bucket and price as their target. */
  readonly modelAliases?: ReadonlyMap<string, string>;
  readonly rateModel?: (provider: UsageProvider, model: string) => string | undefined;
}

export type UsageAggregator = ReturnType<typeof createUsageAggregator>;

export function createUsageAggregator(
  options: UsageAggregateOptions,
  attribution?: AttributionLookup,
  onCounted?: (record: UsageRecord) => void,
) {
  const { rates, priceOverrides, modelAliases, rateModel } = options;
  const aggregator = createAggregator(
    options,
    {
      merge: mergeUsageCopies,
      identify: ({ model }: UsageRecord) => ({ model }),
      empty: () => ({
        totals: { ...tokenTotals(() => 0) },
        categoryCostUsd: { input: 0, cacheRead: 0, cacheWrite: 0, output: 0 },
        speed: { fastCostUsd: 0, ultrafastCostUsd: 0, speedPremiumUsd: 0 },
        sums: {
          costUsd: 0,
          cacheSavingsUsd: 0,
          pricedCachedInputTokens: 0,
          records: 0,
          unpricedRecords: 0,
          unpricedTokens: 0,
        },
      }),
      count({ totals, categoryCostUsd, speed, sums }, record) {
        const price = priceUsage(rates, record, priceOverrides);
        const { costUsd, speedPremiumUsd } = price;
        const savings = cacheSavingsUsd(rates, record, priceOverrides);
        const unpriced = price.costSource === "unpriced";
        addTo(totals, record.totals);
        if (price.categoryCostUsd !== null) addTo(categoryCostUsd, price.categoryCostUsd);
        addTo(speed, {
          fastCostUsd: record.speed === "fast" ? costUsd : 0,
          ultrafastCostUsd: record.speed === "ultrafast" ? costUsd : 0,
          speedPremiumUsd,
        });
        addTo(sums, {
          costUsd,
          cacheSavingsUsd: Math.max(0, savings ?? 0),
          pricedCachedInputTokens: savings === null ? 0 : record.totals.cachedInputTokens,
          records: 1,
          unpricedRecords: unpriced ? 1 : 0,
          unpricedTokens: unpriced ? totalTokens(record.totals) : 0,
        });
      },
      finished: (group, { totals, categoryCostUsd, speed, sums }): UsageBucket => ({
        ...group,
        ...sums,
        ...nonZero(roundedUsd(speed)),
        totals,
        categoryCostUsd: roundedUsd(categoryCostUsd),
      }),
    },
    attribution,
    onCounted,
  );
  return {
    ...aggregator,
    add(record: UsageRecord): boolean {
      const model = modelAliases?.get(record.model);
      if (model === undefined) return aggregator.add(record);
      // An alias takes its target's rate. Only an unpriced target goes through the provider's own
      // rate naming.
      const ownRate = lookupRate(rates, model) === null;
      return aggregator.add({
        ...record,
        model,
        rateModel: ownRate ? rateModel?.(record.provider, model) : undefined,
      });
    },
  };
}
