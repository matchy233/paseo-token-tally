import type { PluginTheme } from "@getpaseo/plugin";
import { Icon, TextInput } from "@getpaseo/plugin/client/ui";
import { useState, type ReactNode } from "react";
import { changeLabel, type ComparedChange, formatChange } from "./comparison.js";
import { searchOptions } from "./screenFilter.js";
import {
  Pressable,
  ScrollView,
  Text,
  View,
  type StyleProp,
  type TextStyle,
  type ViewStyle,
} from "react-native";

export const TABULAR: TextStyle["fontVariant"] = ["tabular-nums"];

export function textStyles(theme: PluginTheme) {
  const { foreground, foregroundMuted } = theme.colors;
  return {
    sectionTitle: { color: foreground, fontSize: 14, lineHeight: 20, fontWeight: "500" },
    label: { color: foregroundMuted, fontSize: 12, lineHeight: 16 },
    body: { color: foreground, fontSize: 14, lineHeight: 20 },
    muted: { color: foregroundMuted, fontSize: 14, lineHeight: 20 },
    figure: {
      color: foreground,
      fontSize: 16,
      lineHeight: 24,
      fontWeight: "500",
      fontVariant: TABULAR,
    },
    axis: { color: foregroundMuted, fontSize: 10, lineHeight: 14, fontVariant: TABULAR },
  } satisfies Record<string, TextStyle>;
}

export interface SegmentOption<Value extends string> {
  readonly value: Value;
  readonly label: string;
}

/** Segmented toggle group: a muted track with the selected option raised. */
export function Segmented<Value extends string>({
  theme,
  label,
  options,
  value,
  onChange,
}: {
  readonly theme: PluginTheme;
  readonly label: string;
  readonly options: readonly SegmentOption<Value>[];
  readonly value: Value;
  readonly onChange: (value: Value) => void;
}) {
  return (
    <View
      accessibilityRole="tablist"
      accessibilityLabel={label}
      style={{
        flexDirection: "row",
        padding: 2,
        borderRadius: 8,
        backgroundColor: theme.colors.surface2,
      }}
    >
      {options.map((option) => {
        const selected = option.value === value;
        return (
          <Pressable
            key={option.value}
            accessibilityRole="tab"
            aria-selected={selected}
            onPress={() => onChange(option.value)}
            style={{
              paddingHorizontal: 10,
              paddingVertical: 3,
              borderRadius: 6,
              borderWidth: 1,
              borderColor: selected ? theme.colors.border : "transparent",
              backgroundColor: selected ? theme.colors.surface0 : "transparent",
            }}
          >
            <Text
              style={{
                fontSize: 13,
                lineHeight: 20,
                color: selected ? theme.colors.foreground : theme.colors.foregroundMuted,
                fontWeight: selected ? "500" : "400",
              }}
            >
              {option.label}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}

export function Section({
  theme,
  title,
  aside,
  gap = 8,
  children,
}: {
  readonly theme: PluginTheme;
  readonly title: string;
  readonly aside?: ReactNode;
  readonly gap?: number;
  readonly children: ReactNode;
}) {
  return (
    <View style={{ gap }}>
      <View
        style={{
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 12,
        }}
      >
        <Text accessibilityRole="header" style={textStyles(theme).sectionTitle}>
          {title}
        </Text>
        {aside}
      </View>
      {children}
    </View>
  );
}

/**
 * A table row that shades while the pointer is over it, as T3's `hover:bg-muted/50`. With
 * `onPress` the whole row is a button named `accessibilityLabel`.
 */
export function HoverRow({
  theme,
  style,
  children,
  onPress,
  accessibilityLabel,
  selected,
  expanded,
}: {
  readonly theme: PluginTheme;
  readonly style: StyleProp<ViewStyle>;
  readonly children: ReactNode;
  readonly onPress?: () => void;
  readonly accessibilityLabel?: string;
  readonly selected?: boolean;
  readonly expanded?: boolean;
}) {
  const [hovered, setHovered] = useState(false);
  const shaded = [style, hovered ? { backgroundColor: theme.colors.surface1 } : null];
  if (onPress) {
    return (
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={accessibilityLabel}
        aria-selected={selected}
        aria-expanded={expanded}
        onPress={onPress}
        onHoverIn={() => setHovered(true)}
        onHoverOut={() => setHovered(false)}
        style={shaded}
      >
        {children}
      </Pressable>
    );
  }
  return (
    <View
      onPointerEnter={() => setHovered(true)}
      onPointerLeave={() => setHovered(false)}
      style={shaded}
    >
      {children}
    </View>
  );
}

export function TextLink({
  theme,
  label,
  accessibilityLabel,
  onPress,
}: {
  readonly theme: PluginTheme;
  readonly label: string;
  readonly accessibilityLabel: string;
  readonly onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      hitSlop={6}
      onPress={onPress}
    >
      <Text style={{ color: theme.colors.accent, fontSize: 12, lineHeight: 16, fontWeight: "500" }}>
        {label}
      </Text>
    </Pressable>
  );
}

export interface FilterOption {
  readonly key: string;
  readonly label: string;
  readonly checked: boolean;
  readonly onPress: () => void;
  readonly leading?: ReactNode;
  /** Muted line under the label, such as a machine's state. */
  readonly detail?: string | null;
}

/**
 * The breadcrumb dropdown with an "All" row on top and a checkbox row per option; `searchable`
 * adds a field, named by its value, that narrows the rows by label.
 */
export function FilterMenu({
  theme,
  label,
  accessibilityLabel,
  all,
  options,
  searchable,
}: {
  readonly theme: PluginTheme;
  readonly label: string;
  readonly accessibilityLabel: string;
  readonly all: Omit<FilterOption, "key" | "leading" | "detail">;
  readonly options: readonly FilterOption[];
  readonly searchable?: string;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const shown = searchOptions(options, query);
  const row = (option: FilterOption) => (
    <Pressable
      key={option.key}
      accessibilityRole="checkbox"
      aria-checked={option.checked}
      onPress={option.onPress}
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: 8,
        paddingHorizontal: 10,
        paddingVertical: 7,
        borderRadius: 6,
      }}
    >
      <View style={{ width: 14 }}>
        {option.checked ? <Icon name="Check" size={14} color={theme.colors.foreground} /> : null}
      </View>
      {option.leading}
      <View style={{ flexShrink: 1 }}>
        <Text style={{ color: theme.colors.foreground, fontSize: 13 }}>{option.label}</Text>
        {option.detail ? (
          <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>{option.detail}</Text>
        ) : null}
      </View>
    </Pressable>
  );
  return (
    <View style={{ zIndex: 20 }}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={accessibilityLabel}
        aria-expanded={open}
        onPress={() => {
          setOpen((value) => !value);
          setQuery("");
        }}
        style={{ flexDirection: "row", alignItems: "center", gap: 4 }}
      >
        <Text style={{ color: theme.colors.foreground, fontSize: 14, fontWeight: "500" }}>
          {label}
        </Text>
        <Icon name="ChevronDown" size={14} color={theme.colors.foregroundMuted} />
      </Pressable>
      {open ? (
        <View
          style={{
            position: "absolute",
            top: 28,
            left: -8,
            minWidth: 200,
            padding: 4,
            borderRadius: 10,
            borderWidth: 1,
            borderColor: theme.colors.border,
            backgroundColor: theme.colors.surface1,
            shadowColor: "#000",
            shadowOpacity: 0.12,
            shadowRadius: 12,
            shadowOffset: { width: 0, height: 4 },
            elevation: 6,
          }}
        >
          {searchable ? (
            <TextInput
              accessibilityLabel={searchable}
              value={query}
              placeholder="Search"
              placeholderTextColor={theme.colors.foregroundMuted}
              autoCapitalize="none"
              autoCorrect={false}
              onChangeText={setQuery}
              style={{
                margin: 4,
                paddingHorizontal: 8,
                paddingVertical: 5,
                borderRadius: 6,
                borderWidth: 1,
                borderColor: theme.colors.border,
                color: theme.colors.foreground,
                fontSize: 13,
              }}
            />
          ) : null}
          {row({
            ...all,
            key: "all",
            onPress: () => {
              all.onPress();
              setOpen(false);
            },
          })}
          <ScrollView style={{ maxHeight: 320 }}>
            {shown.map(row)}
            {shown.length === 0 ? (
              <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12, padding: 10 }}>
                No matches.
              </Text>
            ) : null}
          </ScrollView>
        </View>
      ) : null}
    </View>
  );
}

/** How a figure moved since the earlier window, drawn as T3 draws limit pace: a muted trend icon. */
export function ChangeNote({
  theme,
  change,
  long = false,
}: {
  readonly theme: PluginTheme;
  readonly change: ComparedChange | null;
  /** Names the earlier window after the figure, for a figure that stands alone. */
  readonly long?: boolean;
}) {
  if (!change) return null;
  const direction = change.kind === "ratio" ? Math.sign(change.ratio) : 0;
  const text = formatChange(change);
  return (
    <View
      role="img"
      aria-label={changeLabel(change)}
      style={{ flexDirection: "row", alignItems: "center", gap: 4 }}
    >
      {direction === 0 ? null : (
        <Icon
          name={direction > 0 ? "TrendingUp" : "TrendingDown"}
          size={12}
          color={theme.colors.foregroundMuted}
        />
      )}
      <Text style={[textStyles(theme).label, { fontVariant: TABULAR }]}>
        {long ? `${text} vs ${change.span}` : text}
      </Text>
    </View>
  );
}
