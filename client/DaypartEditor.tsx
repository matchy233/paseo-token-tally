import type { PluginTheme } from "@getpaseo/plugin";
import { Icon } from "@getpaseo/plugin/client/ui";
import { useState } from "react";
import { Pressable, Text, View } from "react-native";
import {
  canStepDaypartBoundary,
  type DaypartBoundaries,
  daypartRanges,
  DEFAULT_DAYPARTS,
  formatHour,
  sameDaypartBoundaries,
  stepDaypartBoundary,
} from "./dayparts.js";
import { GAP, ICON, RADIUS, roles, space } from "./scale.js";
import { figures, font, row, spread } from "./style.js";
import { CENTERED_STATE, textStyles } from "./ui.js";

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
      style={{
        ...CENTERED_STATE,
        width: 24,
        height: 24,
        borderRadius: RADIUS.sm,
        borderWidth: 1,
        borderColor: role.border,
        backgroundColor: role.background,
        opacity: disabled ? 0.35 : 1,
      }}
    >
      <Text style={font(role.foreground, "xs", "medium", { lineHeight: 14 })}>{symbol}</Text>
    </Pressable>
  );
}

export function DaypartEditor({
  theme,
  boundaries,
  onChange,
}: {
  readonly theme: PluginTheme;
  readonly boundaries: DaypartBoundaries;
  readonly onChange: (next: DaypartBoundaries) => void;
}) {
  const role = roles(theme);
  const [open, setOpen] = useState(false);
  const { label } = textStyles(theme);
  const padding = space(1);
  return (
    <View style={{ gap: GAP.related }}>
      <View style={spread(0)}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={open ? "Close time ranges" : "Edit time ranges"}
          accessibilityState={{ expanded: open }}
          onPress={() => setOpen(!open)}
          hitSlop={4}
          style={row(GAP.inline, { padding, borderRadius: RADIUS.sm })}
        >
          <Icon name="SlidersHorizontal" size={ICON["3"]} color={role.muted} />
          <Text style={[label, { color: open ? role.foreground : role.muted }]}>
            {open ? "Done" : "Edit time ranges"}
          </Text>
        </Pressable>
        {open && !sameDaypartBoundaries(boundaries, DEFAULT_DAYPARTS) ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Reset time ranges"
            onPress={() => onChange(DEFAULT_DAYPARTS)}
            hitSlop={4}
            style={{ padding }}
          >
            <Text style={[label, { color: role.accent }]}>Reset</Text>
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
          <Text style={font(role.muted, "2xs")}>Start hour (24h, local)</Text>
          {daypartRanges(boundaries).map((range) => {
            const stepButton = (hours: 1 | -1) => (
              <StepButton
                theme={theme}
                label={`${hours < 0 ? "Earlier" : "Later"} ${range.label} start`}
                symbol={hours < 0 ? "\u2212" : "+"}
                disabled={!canStepDaypartBoundary(boundaries, range.id, hours)}
                onPress={() => onChange(stepDaypartBoundary(boundaries, range.id, hours))}
              />
            );
            return (
              <View key={range.id} style={spread(GAP.related)}>
                <View style={row(GAP.inline, { flex: 1, minWidth: 0 })}>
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
                    <Text numberOfLines={1} style={font(role.foreground, "xs", "medium")}>
                      {range.label}
                    </Text>
                    <Text numberOfLines={1} style={figures(role.muted, "2xs")}>
                      {range.rangeLabel}
                    </Text>
                  </View>
                </View>
                <View style={row(GAP.inline)}>
                  {stepButton(-1)}
                  <Text
                    style={figures(role.foreground, "xs", undefined, {
                      width: 38,
                      textAlign: "center",
                    })}
                  >
                    {formatHour(range.startHour)}
                  </Text>
                  {stepButton(1)}
                </View>
              </View>
            );
          })}
        </View>
      ) : null}
    </View>
  );
}
