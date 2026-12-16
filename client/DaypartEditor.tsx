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
import { useT } from "./messages.js";
import { RADIUS, space, TABULAR, TEXT, WEIGHT } from "./scale.js";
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
          borderColor: theme.colors.border,
          backgroundColor: theme.colors.surface0,
          alignItems: "center",
          justifyContent: "center",
          opacity: disabled ? 0.35 : 1,
        },
        disabled ? null : POINTER,
      ]}
    >
      <Text
        style={{
          color: theme.colors.foreground,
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
  const { t } = useT();
  const canEarlier = canStepDaypartBoundary(boundaries, range.id, -1);
  const canLater = canStepDaypartBoundary(boundaries, range.id, 1);
  return (
    <View
      style={{
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "space-between",
        gap: space(2),
      }}
    >
      <View style={{ flexDirection: "row", alignItems: "center", gap: space(1.5), flex: 1, minWidth: 0 }}>
        <View
          aria-hidden
          style={{
            width: 8,
            height: 8,
            borderRadius: 2,
            backgroundColor: range.color,
            flexShrink: 0,
          }}
        />
        <View style={{ minWidth: 0 }}>
          <Text
            numberOfLines={1}
            style={{ color: theme.colors.foreground, ...TEXT.xs, fontWeight: WEIGHT.medium }}
          >
            {range.label}
          </Text>
          <Text
            numberOfLines={1}
            style={{ color: theme.colors.foregroundMuted, ...TEXT["2xs"], fontVariant: TABULAR }}
          >
            {range.rangeLabel}
          </Text>
        </View>
      </View>
      <View style={{ flexDirection: "row", alignItems: "center", gap: space(1) }}>
        <StepButton
          theme={theme}
          label={t("timeRanges.earlierStart", { label: range.label })}
          symbol={"\u2212"}
          disabled={!canEarlier}
          onPress={() => onChange(stepDaypartBoundary(boundaries, range.id, -1))}
        />
        <Text
          style={{
            color: theme.colors.foreground,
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
          label={t("timeRanges.laterStart", { label: range.label })}
          symbol="+"
          disabled={!canLater}
          onPress={() => onChange(stepDaypartBoundary(boundaries, range.id, 1))}
        />
      </View>
    </View>
  );
}

export function DaypartEditor({ theme, boundaries, onChange }: DaypartEditorProps) {
  const { t } = useT();
  const [open, setOpen] = useState(false);
  const text = textStyles(theme);
  const ranges = daypartRanges(boundaries, t);
  const isDefault = sameDaypartBoundaries(boundaries, DEFAULT_DAYPARTS);
  return (
    <View style={{ gap: space(2) }}>
      <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={open ? t("timeRanges.closeRanges") : t("timeRanges.editRanges")}
          accessibilityState={{ expanded: open }}
          onPress={() => setOpen((current) => !current)}
          hitSlop={4}
          style={[
            {
              flexDirection: "row",
              alignItems: "center",
              gap: space(1.5),
              paddingHorizontal: space(1.5),
              paddingVertical: space(1),
              borderRadius: RADIUS.sm,
            },
            POINTER,
          ]}
        >
          <Icon name="SlidersHorizontal" size={12} color={theme.colors.foregroundMuted} />
          <Text style={[text.label, { color: open ? theme.colors.foreground : theme.colors.foregroundMuted }]}>
            {open ? t("common.done") : t("timeRanges.editRanges")}
          </Text>
        </Pressable>
        {open && !isDefault ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t("timeRanges.resetRanges")}
            onPress={() => onChange(DEFAULT_DAYPARTS)}
            hitSlop={4}
            style={[{ paddingHorizontal: space(1.5), paddingVertical: space(1) }, POINTER]}
          >
            <Text style={[text.label, { color: theme.colors.accent }]}>{t("common.reset")}</Text>
          </Pressable>
        ) : null}
      </View>
      {open ? (
        <View
          style={{
            backgroundColor: theme.colors.surface1,
            borderWidth: 1,
            borderColor: theme.colors.border,
            borderRadius: RADIUS.md,
            padding: space(2.5),
            gap: space(2),
          }}
        >
          <Text style={{ color: theme.colors.foregroundMuted, ...TEXT["2xs"] }}>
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
