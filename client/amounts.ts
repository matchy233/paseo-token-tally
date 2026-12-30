import { totalTokens } from "../shared/tokenTotals.js";
import type { UsageBucket } from "../shared/usage.js";

export type UsageMetric = "cost" | "tokens";

export interface Amount {
  readonly costUsd: number;
  readonly totalTokens: number;
}

export interface BreakdownAmount extends Amount {
  readonly costShare: number;
  readonly tokenShare: number;
}

export function metricValue(amount: Amount, metric: UsageMetric): number {
  return metric === "cost" ? amount.costUsd : amount.totalTokens;
}

export const share = (part: number, whole: number) => (whole > 0 ? part / whole : 0);

export const sharesOf = (amount: Amount, whole: Amount): BreakdownAmount => ({
  ...amount,
  costShare: share(amount.costUsd, whole.costUsd),
  tokenShare: share(amount.totalTokens, whole.totalTokens),
});

/** `Map.groupBy`, which Hermes does not have. */
export function groupBy<Key, Item>(
  items: readonly Item[],
  keyOf: (item: Item) => Key,
): Map<Key, Item[]> {
  const groups = new Map<Key, Item[]>();
  for (const item of items) {
    const key = keyOf(item);
    const group = groups.get(key);
    if (group) group.push(item);
    else groups.set(key, [item]);
  }
  return groups;
}

/** The sum of each of `fields` over all rows; one that a row leaves out counts as 0 there. */
export function sums<Field extends string>(
  rows: readonly { readonly [Name in Field]?: number | undefined }[],
  fields: readonly Field[],
): Record<Field, number> {
  const totals = {} as Record<Field, number>;
  for (const field of fields) {
    let total = 0;
    for (const row of rows) total += row[field] ?? 0;
    totals[field] = total;
  }
  return totals;
}

export const totalOf = (amounts: readonly Amount[]): Amount =>
  sums(amounts, ["costUsd", "totalTokens"]);

export const amountOf = (rows: readonly Pick<UsageBucket, "costUsd" | "totals">[]): Amount =>
  totalOf(rows.map(({ costUsd, totals }) => ({ costUsd, totalTokens: totalTokens(totals) })));

/** Larger first on the metric, then on the other one. */
export function byAmount(metric: UsageMetric): (left: Amount, right: Amount) => number {
  const other: UsageMetric = metric === "cost" ? "tokens" : "cost";
  return (left, right) =>
    metricValue(right, metric) - metricValue(left, metric) ||
    metricValue(right, other) - metricValue(left, other);
}

export function rankRows<Row extends Amount>(rows: readonly Row[], metric: UsageMetric): Row[] {
  return [...rows].sort(byAmount(metric));
}
