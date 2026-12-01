import type { PluginTheme } from "@getpaseo/plugin";
import { View } from "react-native";
import type { MergedUsageSummary } from "./aggregate.js";
import {
  allShown,
  type FilterDimension,
  filterLabel,
  filterOptions,
  isShown,
  type ScreenFilter,
  showAll,
  showValue,
} from "./screenFilter.js";
import { FilterMenu } from "./ui.js";

const MENUS = [
  { dimension: "models", noun: "models" },
  { dimension: "projects", noun: "projects" },
  { dimension: "agents", noun: "agents" },
] as const;

type Labelled = Pick<MergedUsageSummary, "buckets" | "projects" | "agents">;

function DimensionMenu({
  theme,
  dimension,
  noun,
  summary,
  filter,
  labelOf,
  onChange,
}: {
  readonly theme: PluginTheme;
  readonly dimension: (typeof MENUS)[number]["dimension"];
  readonly noun: string;
  readonly summary: Labelled;
  readonly filter: ScreenFilter;
  readonly labelOf: (dimension: FilterDimension, value: string) => string;
  readonly onChange: (next: ScreenFilter) => void;
}) {
  const options = filterOptions(summary, dimension, filter);
  // One option is no choice at all, e.g. projects on a server that reports none.
  if (options.length < 2 && filter[dimension].length === 0) return null;
  const universe = options.map((option) => option.value);
  const all = allShown(filter, dimension, universe);
  return (
    <FilterMenu
      theme={theme}
      searchable={`Search ${noun}`}
      label={filterLabel(dimension, universe, filter[dimension], labelOf)}
      accessibilityLabel={`Filter ${noun}`}
      all={{
        label: `All ${noun}`,
        checked: all,
        onPress: () => onChange(showAll(filter, dimension, universe, !all)),
      }}
      options={options.map((option) => {
        const shown = isShown(filter, dimension, option.value);
        return {
          key: option.value,
          label: option.label,
          checked: shown,
          onPress: () => onChange(showValue(filter, dimension, option.value, !shown)),
        };
      })}
    />
  );
}

/** Model, project and agent menus. */
export function FilterBar({
  theme,
  summary,
  filter,
  labelOf,
  onChange,
}: {
  readonly theme: PluginTheme;
  /** The data before the screen filter, so no filter hides its own options. */
  readonly summary: Labelled | undefined;
  readonly filter: ScreenFilter;
  readonly labelOf: (dimension: FilterDimension, value: string) => string;
  readonly onChange: (next: ScreenFilter) => void;
}) {
  return (
    <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 12 }}>
      {summary
        ? MENUS.map(({ dimension, noun }) => (
            <DimensionMenu
              key={dimension}
              theme={theme}
              dimension={dimension}
              noun={noun}
              summary={summary}
              filter={filter}
              labelOf={labelOf}
              onChange={onChange}
            />
          ))
        : null}
    </View>
  );
}
