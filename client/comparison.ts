import { DEFAULT_RETENTION_DAYS } from "../shared/contracts/settings.js";
import {
  type Amount,
  metricValue,
  type ModelTotals,
  type UsageMetric,
  type UsageOverview,
} from "./aggregate.js";
import type { ScreenFigures } from "./figures.js";
import { formatPercent } from "./format.js";

export type Change = { readonly kind: "new" } | { readonly kind: "ratio"; readonly ratio: number };

/** A change with the earlier window it was measured against. */
export type ComparedChange = Change & { readonly span: string };

/** The earlier window's figures under the same filter, keyed as the screen's rows are. */
export interface Comparison {
  /** Names the earlier window, as in "Up 5% from the previous 7 days". */
  readonly span: string;
  readonly overview: UsageOverview;
  readonly providers: ReadonlyMap<string, Amount>;
  readonly models: ReadonlyMap<string, Amount>;
  readonly projects: ReadonlyMap<string, Amount>;
}

export const modelKey = (model: { readonly provider: string; readonly model: string }) =>
  `${model.provider}:${model.model}`;

export function changeBetween(current: number, earlier: number): Change | null {
  if (earlier > 0) return { kind: "ratio", ratio: (current - earlier) / earlier };
  return current > 0 ? { kind: "new" } : null;
}

export function comparison(earlier: ScreenFigures, span: string): Comparison {
  return {
    span,
    overview: earlier.overview,
    providers: new Map(earlier.overview.providers.map((entry) => [entry.provider, entry])),
    models: new Map(earlier.overview.models.map((entry) => [modelKey(entry), entry])),
    projects: new Map(earlier.projects.map((row) => [row.key, row])),
  };
}

const NOTHING: Amount = { costUsd: 0, totalTokens: 0 };

export type ComparedRows = "providers" | "models" | "projects";

/** Null when there is no earlier window to compare with, or nothing in either. */
export function rowChange(
  compared: Comparison | undefined,
  rows: ComparedRows,
  key: string,
  current: Amount,
  metric: UsageMetric,
): ComparedChange | null {
  if (!compared) return null;
  const change = changeBetween(
    metricValue(current, metric),
    metricValue(compared[rows].get(key) ?? NOTHING, metric),
  );
  return change && { ...change, span: compared.span };
}

/** An unpriced model's cost is unknown, not zero, so its change is in tokens, as T3's model trend is. */
export function modelChange(
  compared: Comparison | undefined,
  model: ModelTotals,
  metric: UsageMetric,
): ComparedChange | null {
  return rowChange(compared, "models", modelKey(model), model, model.unpriced ? "tokens" : metric);
}

export function overviewChange(
  compared: Comparison | undefined,
  current: UsageOverview,
  figure: (overview: UsageOverview) => number,
): ComparedChange | null {
  if (!compared) return null;
  const change = changeBetween(figure(current), figure(compared.overview));
  return change && { ...change, span: compared.span };
}

export function earlierSpan(window: {
  readonly resolution: "hour" | "day";
  readonly periods: number;
}): string {
  if (window.resolution === "hour") return `the previous ${window.periods} hours`;
  return window.periods === 1 ? "the previous day" : `the previous ${window.periods} days`;
}

export function formatChange(change: Change): string {
  if (change.kind === "new") return "new";
  const size = formatPercent(Math.abs(change.ratio));
  if (change.ratio > 0) return `+${size}`;
  return change.ratio < 0 ? `−${size}` : size;
}

export function changeLabel(change: ComparedChange): string {
  const { span } = change;
  if (change.kind === "new") return `New since ${span}`;
  const size = formatPercent(Math.abs(change.ratio));
  if (change.ratio > 0) return `Up ${size} from ${span}`;
  return change.ratio < 0 ? `Down ${size} from ${span}` : `No change from ${span}`;
}

const DAY_MS = 86_400_000;
/** A day on which clocks go back is this much longer than `DAY_MS`. */
const CLOCK_CHANGE_MS = 3_600_000;

/** A machine's stored history limit in days, null for unlimited, or one it could not read. */
export type RetentionSetting = number | null | "unreadable";

/**
 * A machine prunes usage whose transcripts are older than its limit, and that usage may exist
 * nowhere else, so a window starting before any counted machine's limit reads too low. Returns the
 * whole days of history a window from `since` needs, or null when every machine keeps them.
 */
export function retentionShortfall(
  counted: readonly RetentionSetting[],
  since: number,
  now: number,
): number | null {
  const needed = Math.ceil((now - since - CLOCK_CHANGE_MS) / DAY_MS);
  const short = counted.some((setting) => {
    const days = setting === "unreadable" ? DEFAULT_RETENTION_DAYS : setting;
    return days !== null && days < needed;
  });
  return short ? needed : null;
}

export function retentionNote(days: number, span: string): string {
  return `Keep at least ${days} days of history to compare with ${span}`;
}

export function missingUsageNote(days: number): string {
  return `Older usage may be missing: this period needs ${days} days of history`;
}
