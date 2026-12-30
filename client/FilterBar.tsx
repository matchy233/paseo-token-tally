import type { PluginTheme } from "@getpaseo/plugin";
import type { ReactNode } from "react";
import { View } from "react-native";
import type { MergedUsageSummary } from "./aggregate.js";
import {
  allShown,
  type FilterChoice,
  type FilterDimension,
  filterLabel,
  filterOptions,
  isShown,
  type ScreenFilter,
  showAll,
  showValue,
} from "./screenFilter.js";
import { GAP } from "./scale.js";
import { row } from "./style.js";
import { FilterMenu, type FilterOption, type MenuAction } from "./menu.js";

interface FilterProps {
  readonly theme: PluginTheme;
  readonly filter: ScreenFilter;
  readonly onChange: (next: ScreenFilter) => void;
}

type Choice = FilterChoice & Pick<FilterOption, "detail" | "leading">;

export function ChoiceFilter({
  theme,
  filter,
  onChange,
  dimension,
  choices,
  labelOf,
  ...menu
}: FilterProps & {
  readonly dimension: FilterDimension;
  readonly choices: readonly Choice[];
  readonly labelOf?: (dimension: FilterDimension, value: string) => string;
  readonly searchable?: string;
  readonly footer?: MenuAction;
}) {
  const values = choices.map((choice) => choice.value);
  const all = allShown(filter, dimension, values);
  const label =
    labelOf ?? ((_, value) => choices.find((choice) => choice.value === value)?.label ?? value);
  return (
    <FilterMenu
      {...menu}
      theme={theme}
      label={filterLabel(dimension, values, filter[dimension], label)}
      accessibilityLabel={`Filter ${dimension}`}
      all={{
        label: `All ${dimension}`,
        checked: all,
        onPress: () => onChange(showAll(filter, dimension, values, !all)),
      }}
      options={choices.map(({ value, ...choice }) => {
        const checked = isShown(filter, dimension, value);
        return {
          ...choice,
          key: value,
          checked,
          onPress: () => onChange(showValue(filter, dimension, value, !checked)),
        };
      })}
    />
  );
}

type Labelled = Pick<MergedUsageSummary, "buckets" | "projects">;

const NOTHING_YET: Labelled = { buckets: [], projects: {} };

export function DimensionMenu({
  dimension,
  summary,
  ...props
}: FilterProps & {
  readonly dimension: "models" | "projects";
  readonly summary: Labelled | undefined;
  readonly labelOf: (dimension: FilterDimension, value: string) => string;
}) {
  return (
    <ChoiceFilter
      {...props}
      dimension={dimension}
      searchable={`Search ${dimension}`}
      choices={filterOptions(summary ?? NOTHING_YET, dimension, props.filter)}
    />
  );
}

/** One option is no choice at all, e.g. a single model in the window. */
export function offersModels(summary: Labelled | undefined, filter: ScreenFilter): boolean {
  if (!summary) return false;
  return filterOptions(summary, "models", filter).length > 1 || filter.models.length > 0;
}

/** The row under the breadcrumb: the machine menu, and optionally the model menu. */
export function FilterBar({
  machines,
  showModels = true,
  ...menu
}: FilterProps & {
  readonly machines: ReactNode;
  readonly summary: Labelled | undefined;
  readonly labelOf: (dimension: FilterDimension, value: string) => string;
  readonly showModels?: boolean;
}) {
  const models = showModels && offersModels(menu.summary, menu.filter);
  if (!machines && !models) return null;
  return (
    <View style={row(GAP.group, { flexWrap: "wrap" })}>
      {machines}
      {models ? <DimensionMenu {...menu} dimension="models" /> : null}
    </View>
  );
}
