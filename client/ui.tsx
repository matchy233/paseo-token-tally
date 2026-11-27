import type { PluginTheme } from "@getpaseo/plugin";
import { useState, type ReactNode } from "react";
import {
  Pressable,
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
            accessibilityState={{ selected }}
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

/** A table row that shades while the pointer is over it, as T3's `hover:bg-muted/50`. */
export function HoverRow({
  theme,
  style,
  children,
}: {
  readonly theme: PluginTheme;
  readonly style: StyleProp<ViewStyle>;
  readonly children: ReactNode;
}) {
  const [hovered, setHovered] = useState(false);
  return (
    <View
      onPointerEnter={() => setHovered(true)}
      onPointerLeave={() => setHovered(false)}
      style={[style, hovered ? { backgroundColor: theme.colors.surface1 } : null]}
    >
      {children}
    </View>
  );
}
