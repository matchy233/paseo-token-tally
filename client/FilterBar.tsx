import type { PluginTheme } from "@getpaseo/plugin";
import { View } from "react-native";
import type { MergedUsageSummary } from "./aggregate.js";
import {
  clearDimension,
  type FilterDimension,
  filterLabel,
  filterOptions,
  menuChecked,
  type ScreenFilter,
  toggleFromMenu,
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
  return (
    <FilterMenu
      theme={theme}
      searchable={`Search ${noun}`}
      label={filterLabel(dimension, filter[dimension], labelOf)}
      accessibilityLabel={`Filter ${noun}`}
      all={{
        label: `All ${noun}`,
        checked: filter[dimension].length === 0,
        onPress: () => onChange(clearDimension(filter, dimension)),
      }}
      options={options.map((option) => ({
        key: option.value,
        label: option.label,
        checked: menuChecked(filter, dimension, option.value),
        onPress: () => onChange(toggleFromMenu(filter, dimension, option.value, universe)),
      }))}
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
