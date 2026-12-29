import type { PluginTheme } from "@getpaseo/plugin";
import { Icon } from "@getpaseo/plugin/client/ui";
import { useState } from "react";
import { Platform, Pressable, Text, View } from "react-native";
import {
  canStepDaypartBoundary,
  type DaypartBoundaries,
  type DaypartRange,
  daypartRanges,
  DEFAULT_DAYPARTS,
  formatHour,
  sameDaypartBoundaries,
  stepDaypartBoundary,
} from "./dayparts.js";
import { GAP, ICON, RADIUS, roles, space, TABULAR, TEXT, WEIGHT } from "./scale.js";
import { textStyles } from "./ui.js";

export interface DaypartEditorProps {
  readonly theme: PluginTheme;
  readonly boundaries: DaypartBoundaries;
  readonly onChange: (next: DaypartBoundaries) => void;
}

const POINTER = Platform.OS === "web" ? ({ cursor: "pointer" } as const) : null;

function StepButton({
  theme,
  label,
  symbol,
  disabled,
  onPress,
}: {
  readonly theme: PluginTheme;
  readonly label: string;
  readonly symbol: string;
  readonly disabled: boolean;
  readonly onPress: () => void;
}) {
  const role = roles(theme);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      disabled={disabled}
      onPress={onPress}
      hitSlop={4}
      style={[
        {
          width: 24,
          height: 24,
          borderRadius: RADIUS.sm,
          borderWidth: 1,
          borderColor: role.border,
          backgroundColor: role.background,
          alignItems: "center",
          justifyContent: "center",
          opacity: disabled ? 0.35 : 1,
        },
        disabled ? null : POINTER,
      ]}
    >
      <Text
        style={{
          color: role.foreground,
          ...TEXT.xs,
          fontWeight: WEIGHT.medium,
          lineHeight: 14,
        }}
      >
        {symbol}
      </Text>
    </Pressable>
  );
}

function DaypartRow({
  theme,
  range,
  boundaries,
  onChange,
}: {
  readonly theme: PluginTheme;
  readonly range: DaypartRange;
  readonly boundaries: DaypartBoundaries;
  readonly onChange: (next: DaypartBoundaries) => void;
}) {
  const role = roles(theme);
  const canEarlier = canStepDaypartBoundary(boundaries, range.id, -1);
  const canLater = canStepDaypartBoundary(boundaries, range.id, 1);
  return (
    <View
      style={{
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "space-between",
        gap: GAP.related,
      }}
    >
      <View style={{ flexDirection: "row", alignItems: "center", gap: GAP.inline, flex: 1, minWidth: 0 }}>
        <View
          aria-hidden
          style={{
            width: 8,
            height: 8,
            borderRadius: RADIUS.xs,
            backgroundColor: range.color,
            flexShrink: 0,
          }}
        />
        <View style={{ minWidth: 0 }}>
          <Text
            numberOfLines={1}
            style={{ color: role.foreground, ...TEXT.xs, fontWeight: WEIGHT.medium }}
          >
            {range.label}
          </Text>
          <Text
            numberOfLines={1}
            style={{ color: role.muted, ...TEXT["2xs"], fontVariant: TABULAR }}
          >
            {range.rangeLabel}
          </Text>
        </View>
      </View>
      <View style={{ flexDirection: "row", alignItems: "center", gap: GAP.inline }}>
        <StepButton
          theme={theme}
          label={`Earlier ${range.label} start`}
          symbol={"\u2212"}
          disabled={!canEarlier}
          onPress={() => onChange(stepDaypartBoundary(boundaries, range.id, -1))}
        />
        <Text
          style={{
            color: role.foreground,
            ...TEXT.xs,
            fontVariant: TABULAR,
            width: 38,
            textAlign: "center",
          }}
        >
          {formatHour(range.startHour)}
        </Text>
        <StepButton
          theme={theme}
          label={`Later ${range.label} start`}
          symbol="+"
          disabled={!canLater}
          onPress={() => onChange(stepDaypartBoundary(boundaries, range.id, 1))}
        />
      </View>
    </View>
  );
}

export function DaypartEditor({ theme, boundaries, onChange }: DaypartEditorProps) {
  const role = roles(theme);
  const [open, setOpen] = useState(false);
  const text = textStyles(theme);
  const ranges = daypartRanges(boundaries);
  const isDefault = sameDaypartBoundaries(boundaries, DEFAULT_DAYPARTS);
  return (
    <View style={{ gap: GAP.related }}>
      <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={open ? "Close time ranges" : "Edit time ranges"}
          accessibilityState={{ expanded: open }}
          onPress={() => setOpen((current) => !current)}
          hitSlop={4}
          style={[
            {
              flexDirection: "row",
              alignItems: "center",
              gap: GAP.inline,
              paddingHorizontal: space(1),
              paddingVertical: space(1),
              borderRadius: RADIUS.sm,
            },
            POINTER,
          ]}
        >
          <Icon name="SlidersHorizontal" size={ICON["3"]} color={role.muted} />
          <Text style={[text.label, { color: open ? role.foreground : role.muted }]}>
            {open ? "Done" : "Edit time ranges"}
          </Text>
        </Pressable>
        {open && !isDefault ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Reset time ranges"
            onPress={() => onChange(DEFAULT_DAYPARTS)}
            hitSlop={4}
            style={[{ paddingHorizontal: space(1), paddingVertical: space(1) }, POINTER]}
          >
            <Text style={[text.label, { color: role.accent }]}>Reset</Text>
          </Pressable>
        ) : null}
      </View>
      {open ? (
        <View
          style={{
            backgroundColor: role.container,
            borderWidth: 1,
            borderColor: role.border,
            borderRadius: RADIUS.md,
            padding: space(3),
            gap: GAP.related,
          }}
        >
          <Text style={{ color: role.muted, ...TEXT["2xs"] }}>
            Start hour (24h, local)
          </Text>
          {ranges.map((range) => (
            <DaypartRow
              key={range.id}
              theme={theme}
              range={range}
              boundaries={boundaries}
              onChange={onChange}
            />
          ))}
        </View>
      ) : null}
    </View>
  );
}
