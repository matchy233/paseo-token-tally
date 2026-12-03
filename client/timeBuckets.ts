export type RowExtremum = "peak" | "lowest" | null;

export interface PositiveBounds {
  readonly peak: number;
  readonly lowest: number;
}

export interface TimeBucketRow<Id extends string = string> {
  readonly id: Id;
  readonly value: number;
  readonly periodKeys: readonly string[];
}

const EMPTY_KEYS: ReadonlySet<string> = new Set();

export function positiveBounds(values: readonly number[]): PositiveBounds {
  let peak = 0;
  let lowest = Number.POSITIVE_INFINITY;
  for (const value of values) {
    if (value <= 0) continue;
    if (value > peak) peak = value;
    if (value < lowest) lowest = value;
  }
  return { peak, lowest: Number.isFinite(lowest) ? lowest : 0 };
}

export function rowExtremum(value: number, bounds: PositiveBounds): RowExtremum {
  if (value <= 0 || bounds.peak <= bounds.lowest) return null;
  if (value === bounds.peak) return "peak";
  if (value === bounds.lowest) return "lowest";
  return null;
}

export function bucketIdForKey<Id extends string>(
  rows: readonly TimeBucketRow<Id>[],
  key: string | null,
): Id | null {
  if (key === null) return null;
  const direct = rows.find((row) => row.id === key && row.value > 0);
  if (direct) return direct.id;
  const member = rows.find((row) => row.periodKeys.includes(key));
  return member ? member.id : null;
}

export function bucketItemKeys<Id extends string>(
  rows: readonly TimeBucketRow<Id>[],
  activeId: string | null,
): ReadonlySet<string> {
  if (activeId === null) return EMPTY_KEYS;
  const row = rows.find((entry) => entry.id === activeId);
  return row ? new Set(row.periodKeys) : new Set([activeId]);
}
