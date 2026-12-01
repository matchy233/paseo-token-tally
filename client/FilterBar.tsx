import type { PluginTheme } from "@getpaseo/plugin";
import type { ReactNode } from "react";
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
import { space } from "./scale.js";
import { FilterMenu } from "./ui.js";

type Labelled = Pick<MergedUsageSummary, "buckets" | "projects" | "agents">;

const NOTHING_YET: Labelled = { buckets: [], projects: {}, agents: {} };

export function DimensionMenu({
  theme,
  dimension,
  summary,
  filter,
  labelOf,
  onChange,
}: {
  readonly theme: PluginTheme;
  readonly dimension: "models" | "projects" | "agents";
  /** Undefined while loading; the menu still shows, so the header does not shift. */
  readonly summary: Labelled | undefined;
  readonly filter: ScreenFilter;
  readonly labelOf: (dimension: FilterDimension, value: string) => string;
  readonly onChange: (next: ScreenFilter) => void;
}) {
  const options = filterOptions(summary ?? NOTHING_YET, dimension, filter);
  const universe = options.map((option) => option.value);
  const all = allShown(filter, dimension, universe);
  return (
    <FilterMenu
      theme={theme}
      searchable={`Search ${dimension}`}
      label={filterLabel(dimension, universe, filter[dimension], labelOf)}
      accessibilityLabel={`Filter ${dimension}`}
      all={{
        label: `All ${dimension}`,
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

/** One option is no choice at all, e.g. agents on a server that reports none. */
function offersChoice(
  summary: Labelled,
  dimension: "models" | "agents",
  filter: ScreenFilter,
): boolean {
  return filterOptions(summary, dimension, filter).length > 1 || filter[dimension].length > 0;
}

/** The row under the breadcrumb: the machine menu, then the model and agent menus. */
export function FilterBar({
  theme,
  machines,
  summary,
  filter,
  labelOf,
  onChange,
}: {
  readonly theme: PluginTheme;
  readonly machines: ReactNode;
  /** The data before the screen filter, so no filter hides its own options. */
  readonly summary: Labelled | undefined;
  readonly filter: ScreenFilter;
  readonly labelOf: (dimension: FilterDimension, value: string) => string;
  readonly onChange: (next: ScreenFilter) => void;
}) {
  return (
    <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: space(3) }}>
      {machines}
      {summary
        ? (["models", "agents"] as const)
            .filter((dimension) => offersChoice(summary, dimension, filter))
            .map((dimension) => (
              <DimensionMenu
                key={dimension}
                theme={theme}
                dimension={dimension}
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
