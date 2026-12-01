import type { UsageBucket, UsageProvider } from "../shared/usage.js";
import { ALL_PROVIDERS, type MergedUsageSummary, PROVIDER_LABELS } from "./aggregate.js";

export const FILTER_DIMENSIONS = ["providers", "machines", "models", "projects", "agents"] as const;
export type FilterDimension = (typeof FILTER_DIMENSIONS)[number];
type BucketDimension = "providers" | "models" | "projects" | "agents";

/** Per dimension, the values the screen keeps; an empty list keeps every value. */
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
  const narrowed = BUCKET_DIMENSIONS.filter((dimension) => filter[dimension].length > 0);
  return buckets.filter((bucket) =>
    narrowed.every((dimension) => filter[dimension].includes(BUCKET_VALUE[dimension](bucket))),
  );
}

/** Session counts come per provider, so a narrower filter leaves them without a true figure. */
export function narrowsSessions(filter: ScreenFilter): boolean {
  return filter.models.length > 0 || filter.projects.length > 0 || filter.agents.length > 0;
}

export function visibleProviders(filter: ScreenFilter): ReadonlySet<UsageProvider> {
  return filter.providers.length === 0
    ? ALL_PROVIDERS
    : new Set(filter.providers as readonly UsageProvider[]);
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

/** How a chip or menu names one kept value of any dimension. */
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

/** Built from the unfiltered data plus the current selection, so no filter hides its own options. */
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

export function menuChecked(filter: ScreenFilter, dimension: FilterDimension, value: string) {
  return filter[dimension].length === 0 || filter[dimension].includes(value);
}

/**
 * A checkbox menu over `universe`: with everything shown, a press hides that value; otherwise it
 * flips the value. Keeping every value again clears the dimension; the last value stays checked.
 */
export function toggleFromMenu(
  filter: ScreenFilter,
  dimension: FilterDimension,
  value: string,
  universe: readonly string[],
): ScreenFilter {
  const kept = filter[dimension].length === 0 ? universe : filter[dimension];
  const next = kept.includes(value)
    ? kept.filter((entry) => entry !== value)
    : universe.filter((entry) => entry === value || kept.includes(entry));
  if (next.length === 0) return filter;
  return { ...filter, [dimension]: universe.every((entry) => next.includes(entry)) ? [] : next };
}

/** A tapped breakdown row narrows to its value, or takes it out when it is already kept. */
export function toggleFromRow(
  filter: ScreenFilter,
  dimension: FilterDimension,
  value: string,
): ScreenFilter {
  const kept = filter[dimension];
  return {
    ...filter,
    [dimension]: kept.includes(value) ? kept.filter((entry) => entry !== value) : [...kept, value],
  };
}

export function clearDimension(filter: ScreenFilter, dimension: FilterDimension): ScreenFilter {
  return { ...filter, [dimension]: [] };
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
  kept: readonly string[],
  labelOf: (dimension: FilterDimension, value: string) => string,
): string {
  const [only] = kept;
  if (only === undefined) return `All ${NOUNS[dimension]}`;
  return kept.length === 1 ? labelOf(dimension, only) : `${kept.length} ${NOUNS[dimension]}`;
}

export interface FilterChip {
  readonly dimension: FilterDimension;
  readonly text: string;
}

export function activeChips(
  filter: ScreenFilter,
  labelOf: (dimension: FilterDimension, value: string) => string,
): FilterChip[] {
  return FILTER_DIMENSIONS.filter((dimension) => filter[dimension].length > 0).map((dimension) => ({
    dimension,
    text: filterLabel(dimension, filter[dimension], labelOf),
  }));
}

/** A kept list that names no listed machine shows them all rather than none. */
export function hiddenMachines(
  kept: readonly string[],
  serverIds: readonly string[],
): ReadonlySet<string> {
  if (!serverIds.some((serverId) => kept.includes(serverId))) return new Set();
  return new Set(serverIds.filter((serverId) => !kept.includes(serverId)));
}

export function machinesFromHidden(
  hidden: ReadonlySet<string>,
  serverIds: readonly string[],
): string[] {
  return hidden.size === 0 ? [] : serverIds.filter((serverId) => !hidden.has(serverId));
}
