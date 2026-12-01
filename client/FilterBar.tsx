import type { PluginTheme } from "@getpaseo/plugin";
import { Icon } from "@getpaseo/plugin/client/ui";
import { Pressable, Text, View } from "react-native";
import type { MergedUsageSummary } from "./aggregate.js";
import {
  activeChips,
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

function Chip({
  theme,
  text,
  onRemove,
}: {
  readonly theme: PluginTheme;
  readonly text: string;
  readonly onRemove: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`Remove filter ${text}`}
      onPress={onRemove}
      hitSlop={4}
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: 4,
        paddingLeft: 8,
        paddingRight: 6,
        paddingVertical: 2,
        borderRadius: 999,
        borderWidth: 1,
        borderColor: theme.colors.border,
        backgroundColor: theme.colors.surface1,
      }}
    >
      <Text
        numberOfLines={1}
        style={{ color: theme.colors.foreground, fontSize: 12, maxWidth: 200 }}
      >
        {text}
      </Text>
      <Icon name="X" size={12} color={theme.colors.foregroundMuted} />
    </Pressable>
  );
}

/** Model, project and agent menus, then one removable chip per narrowed dimension. */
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
  const chips = activeChips(filter, labelOf);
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
      {chips.length > 0 ? (
        <View
          accessibilityLabel="Active filters"
          style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}
        >
          {chips.map((chip) => (
            <Chip
              key={chip.dimension}
              theme={theme}
              text={chip.text}
              onRemove={() => onChange(clearDimension(filter, chip.dimension))}
            />
          ))}
        </View>
      ) : null}
    </View>
  );
}
