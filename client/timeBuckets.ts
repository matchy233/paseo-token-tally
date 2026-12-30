import { metricValue, type PeriodTotals, type UsageMetric } from "./aggregate.js";

export type RowExtremum = "peak" | "lowest" | null;

export interface TimeBucket<Id extends string = string> {
  readonly id: Id;
  readonly value: number;
  readonly costUsd: number;
  readonly totalTokens: number;
  readonly periodKeys: readonly string[];
}

/** How a bucket stands among the others: its part of the total, and its size next to the largest. */
export interface BucketRank {
  readonly share: number;
  readonly ratio: number;
  readonly extremum: RowExtremum;
}

export interface BucketSummary<Row> {
  readonly total: number;
  readonly peak: number;
  readonly lowest: number;
  readonly rows: readonly Row[];
}

/** Adds up the periods that `idOf` puts into each bucket, leaving out periods without use. */
export function sumBuckets<Id extends string>(
  ids: readonly Id[],
  periods: readonly PeriodTotals[],
  metric: UsageMetric,
  idOf: (period: string) => Id | null,
): readonly TimeBucket<Id>[] {
  const buckets = ids.map((id) => ({
    id,
    value: 0,
    costUsd: 0,
    totalTokens: 0,
    periodKeys: [] as string[],
  }));
  for (const entry of periods) {
    const value = metricValue(entry, metric);
    const id = value > 0 ? idOf(entry.period) : null;
    const bucket = buckets.find((candidate) => candidate.id === id);
    if (!bucket) continue;
    bucket.value += value;
    bucket.costUsd += entry.costUsd;
    bucket.totalTokens += entry.totalTokens;
    bucket.periodKeys.push(entry.period);
  }
  return buckets;
}

export function rankBuckets<Bucket extends TimeBucket>(
  buckets: readonly Bucket[],
): BucketSummary<Bucket & BucketRank> {
  const used = buckets.map(({ value }) => value).filter((value) => value > 0);
  if (used.length === 0) return { total: 0, peak: 0, lowest: 0, rows: [] };
  const total = used.reduce((sum, value) => sum + value, 0);
  const peak = Math.max(...used);
  const lowest = Math.min(...used);
  const extremum = (value: number) =>
    peak === lowest ? null : value === peak ? "peak" : value === lowest ? "lowest" : null;
  return {
    total,
    peak,
    lowest,
    rows: buckets.map((bucket) => ({
      ...bucket,
      share: bucket.value / total,
      ratio: bucket.value / peak,
      extremum: extremum(bucket.value),
    })),
  };
}
