import type { PluginTheme } from "@getpaseo/plugin";
import { Text, type TextStyle, View } from "react-native";
import type { TableColumns } from "./responsive.js";
import { roles, space, TABULAR } from "./scale.js";
import { textStyles } from "./ui.js";

export function figureStyle(theme: PluginTheme, width: number, strong = false): TextStyle {
  const role = roles(theme);
  return {
    ...textStyles(theme).body,
    width,
    flexShrink: 0,
    textAlign: "right",
    color: strong ? role.foreground : role.muted,
    fontVariant: TABULAR,
  };
}

export function ShareLine({
  value,
  peak,
  color,
}: {
  readonly value: number;
  readonly peak: number;
  readonly color: string;
}) {
  return (
    <View aria-hidden style={{ marginTop: space(2), height: 2, maxWidth: 192, width: "100%" }}>
      {value > 0 && peak > 0 ? (
        <View
          style={{
            height: 2,
            borderRadius: 1,
            minWidth: 8,
            width: `${(value / peak) * 100}%`,
            backgroundColor: color,
          }}
        />
      ) : null}
    </View>
  );
}

export function BreakdownHeader({
  theme,
  columns,
  name,
  figures,
  interactive,
}: {
  readonly theme: PluginTheme;
  readonly columns: TableColumns;
  readonly name: string;
  readonly figures: readonly (readonly [label: string, width: number])[];
  readonly interactive?: boolean;
}) {
  const label = { ...textStyles(theme).label, paddingVertical: space(2) };
  return (
    <View
      style={{
        flexDirection: "row",
        alignItems: "center",
        borderBottomWidth: 1,
        borderBottomColor: roles(theme).border,
        paddingHorizontal: space(2),
      }}
    >
      <Text style={[label, { width: columns.index, flexShrink: 0 }]}>#</Text>
      <Text style={[label, { flex: 1, minWidth: 0 }]}>{name}</Text>
      {figures.map(([title, width]) => (
        <Text key={title} style={[label, { width, flexShrink: 0, textAlign: "right" }]}>
          {title}
        </Text>
      ))}
      {interactive ? <View aria-hidden style={{ width: columns.cue, flexShrink: 0 }} /> : null}
    </View>
  );
}
