import type { UsageBucket, UsageProvider } from "../shared/usage.js";
import { ALL_PROVIDERS, type MergedUsageSummary, PROVIDER_LABELS } from "./aggregate.js";

export const FILTER_DIMENSIONS = ["providers", "machines", "models", "projects", "agents"] as const;
export type FilterDimension = (typeof FILTER_DIMENSIONS)[number];
type BucketDimension = "providers" | "models" | "projects" | "agents";

/** Per dimension, the values the screen hides, as T3's provider menu; an empty list shows all. */
export type ScreenFilter = { readonly [Dimension in FilterDimension]: readonly string[] };

export const NO_FILTER: ScreenFilter = {
  providers: [],
  machines: [],
  models: [],
  projects: [],
  agents: [],
};

/** The value of a bucket with no project or no agent. Real keys never are empty. */
export const NONE_KEY = "";

const BUCKET_VALUE: Record<BucketDimension, (bucket: UsageBucket) => string> = {
  providers: (bucket) => bucket.provider,
  models: (bucket) => bucket.model,
  projects: (bucket) => bucket.project ?? NONE_KEY,
  agents: (bucket) => bucket.agent ?? NONE_KEY,
};
const BUCKET_DIMENSIONS = Object.keys(BUCKET_VALUE) as BucketDimension[];

/** Machines are left out: the merge drops hidden machines before any bucket is seen. */
export function filterBuckets<Bucket extends UsageBucket>(
  buckets: readonly Bucket[],
  filter: ScreenFilter,
): Bucket[] {
  return buckets.filter((bucket) =>
    BUCKET_DIMENSIONS.every((dimension) =>
      isShown(filter, dimension, BUCKET_VALUE[dimension](bucket)),
    ),
  );
}

/** Session counts come per provider, so a narrower filter leaves them without a true figure. */
export function narrowsSessions(filter: ScreenFilter): boolean {
  return filter.models.length > 0 || filter.projects.length > 0 || filter.agents.length > 0;
}

export function visibleProviders(filter: ScreenFilter): ReadonlySet<UsageProvider> {
  return new Set([...ALL_PROVIDERS].filter((provider) => isShown(filter, "providers", provider)));
}

export interface FilterChoice {
  readonly value: string;
  readonly label: string;
}

type Labelled = Pick<MergedUsageSummary, "projects" | "agents"> & {
  readonly buckets: readonly UsageBucket[];
};

export function optionLabel(
  summary: Pick<MergedUsageSummary, "projects" | "agents">,
  dimension: "models" | "projects" | "agents",
  value: string,
): string {
  if (dimension === "projects") {
    return value === NONE_KEY ? "No project" : (summary.projects[value]?.name ?? value);
  }
  if (dimension === "agents") {
    if (value === NONE_KEY) return "Outside Paseo";
    return summary.agents[value]?.title || "Untitled agent";
  }
  return value;
}

/** How a menu names one value of any dimension. */
export function valueLabel(
  dimension: FilterDimension,
  value: string,
  machines: readonly { readonly serverId: string; readonly label: string }[],
  summary: Pick<MergedUsageSummary, "projects" | "agents"> | undefined,
): string {
  if (dimension === "providers") return PROVIDER_LABELS[value as UsageProvider] ?? value;
  if (dimension === "machines") {
    return machines.find((machine) => machine.serverId === value)?.label ?? value;
  }
  if (dimension === "models" || summary === undefined) return value;
  return optionLabel(summary, dimension, value);
}

/** Built from the unfiltered data plus the hidden values, so no filter hides its own options. */
export function filterOptions(
  summary: Labelled,
  dimension: "models" | "projects" | "agents",
  filter: ScreenFilter,
): FilterChoice[] {
  const values = new Set([...summary.buckets.map(BUCKET_VALUE[dimension]), ...filter[dimension]]);
  return [...values]
    .map((value) => ({ value, label: optionLabel(summary, dimension, value) }))
    .sort((left, right) => left.label.localeCompare(right.label));
}

export function searchOptions<Option extends { readonly label: string }>(
  options: readonly Option[],
  query: string,
): readonly Option[] {
  const needle = query.trim().toLowerCase();
  return needle === ""
    ? options
    : options.filter((option) => option.label.toLowerCase().includes(needle));
}

export function isShown(filter: ScreenFilter, dimension: FilterDimension, value: string): boolean {
  return !filter[dimension].includes(value);
}

export function showValue(
  filter: ScreenFilter,
  dimension: FilterDimension,
  value: string,
  shown: boolean,
): ScreenFilter {
  const hidden = filter[dimension].filter((entry) => entry !== value);
  return { ...filter, [dimension]: shown ? hidden : [...hidden, value] };
}

/** The "All" item is checked while every value in `universe` is shown. */
export function allShown(
  filter: ScreenFilter,
  dimension: FilterDimension,
  universe: readonly string[],
): boolean {
  return universe.every((value) => isShown(filter, dimension, value));
}

/** T3's "All" item: checking it shows everything, unchecking it hides all of `universe`. */
export function showAll(
  filter: ScreenFilter,
  dimension: FilterDimension,
  universe: readonly string[],
  shown: boolean,
): ScreenFilter {
  const hidden = shown ? [] : [...new Set([...filter[dimension], ...universe])];
  return { ...filter, [dimension]: hidden };
}

const NOUNS: Record<FilterDimension, string> = {
  providers: "providers",
  machines: "machines",
  models: "models",
  projects: "projects",
  agents: "agents",
};

export function filterLabel(
  dimension: FilterDimension,
  universe: readonly string[],
  hidden: readonly string[],
  labelOf: (dimension: FilterDimension, value: string) => string,
): string {
  const shown = universe.filter((value) => !hidden.includes(value));
  const noun = NOUNS[dimension];
  if (shown.length === universe.length) return `All ${noun}`;
  const [only] = shown;
  if (only === undefined) return `No ${noun}`;
  return shown.length === 1 ? labelOf(dimension, only) : `${shown.length} ${noun}`;
}
