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
import { useT } from "./messages.js";
import { space } from "./scale.js";
import type { MessageKey } from "./translations.js";

const DIMENSION_KEYS: Readonly<Record<"models" | "projects", MessageKey>> = {
  models: "dimensions.models",
  projects: "dimensions.projects",
};
import { FilterMenu } from "./ui.js";

type Labelled = Pick<MergedUsageSummary, "buckets" | "projects">;

const NOTHING_YET: Labelled = { buckets: [], projects: {} };

export function DimensionMenu({
  theme,
  dimension,
  summary,
  filter,
  labelOf,
  onChange,
}: {
  readonly theme: PluginTheme;
  readonly dimension: "models" | "projects";
  /** Undefined while loading; the menu still shows, so the header does not shift. */
  readonly summary: Labelled | undefined;
  readonly filter: ScreenFilter;
  readonly labelOf: (dimension: FilterDimension, value: string) => string;
  readonly onChange: (next: ScreenFilter) => void;
}) {
  const { t } = useT();
  const options = filterOptions(summary ?? NOTHING_YET, dimension, filter, t);
  const universe = options.map((option) => option.value);
  const all = allShown(filter, dimension, universe);
  return (
    <FilterMenu
      theme={theme}
      searchable={t("filters.search", { dimension: t(DIMENSION_KEYS[dimension]) })}
      label={filterLabel(dimension, universe, filter[dimension], labelOf, t)}
      accessibilityLabel={t("filters.filter", { dimension: t(DIMENSION_KEYS[dimension]) })}
      all={{
        label: t("filters.all", { dimension: t(DIMENSION_KEYS[dimension]) }),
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

/** One option is no choice at all, e.g. a single model in the window. */
export function offersModels(summary: Labelled | undefined, filter: ScreenFilter): boolean {
  if (!summary) return false;
  return filterOptions(summary, "models", filter).length > 1 || filter.models.length > 0;
}

/** The row under the breadcrumb: the machine menu, and optionally the model menu. */
export function FilterBar({
  theme,
  machines,
  summary,
  filter,
  labelOf,
  onChange,
  showModels = true,
}: {
  readonly theme: PluginTheme;
  readonly machines: ReactNode;
  /** The data before the screen filter, so no filter hides its own options. */
  readonly summary: Labelled | undefined;
  readonly filter: ScreenFilter;
  readonly labelOf: (dimension: FilterDimension, value: string) => string;
  readonly onChange: (next: ScreenFilter) => void;
  readonly showModels?: boolean;
}) {
  const models = showModels && offersModels(summary, filter);
  if (!machines && !models) return null;
  return (
    <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: space(3) }}>
      {machines}
      {models ? (
        <DimensionMenu
          theme={theme}
          dimension="models"
          summary={summary}
          filter={filter}
          labelOf={labelOf}
          onChange={onChange}
        />
      ) : null}
    </View>
  );
}
