import type { PluginTheme } from "@getpaseo/plugin";
import { Pressable, Text, View } from "react-native";
import type { UsageMetric } from "./aggregate.js";
import { formatMetric, formatPercent } from "./format.js";
import { RADIUS, space, TABULAR, TEXT, WEIGHT } from "./scale.js";
import { textStyles } from "./ui.js";
import type { WeekdayId, WeekdayRow, WeekdaySummary } from "./weekday.js";

export interface WeekdayChartProps {
  readonly theme: PluginTheme;
  readonly metric: UsageMetric;
  readonly summary: WeekdaySummary;
  readonly compact?: boolean;
  readonly activeId: WeekdayId | null;
  readonly onActiveChange: (id: WeekdayId | null) => void;
  readonly onClearActive?: (id: WeekdayId) => void;
}

function WeekdayBarRow({
  theme,
  metric,
  row,
  compact,
  highlighted,
  dimmed,
  onActiveChange,
  onClearActive,
}: {
  readonly theme: PluginTheme;
  readonly metric: UsageMetric;
  readonly row: WeekdayRow;
  readonly compact: boolean;
  readonly highlighted: boolean;
  readonly dimmed: boolean;
  readonly onActiveChange: (id: WeekdayId | null) => void;
  readonly onClearActive: (id: WeekdayId) => void;
}) {
  const text = textStyles(theme);
  const interactive = row.value > 0;
  return (
    <Pressable
      role="listitem"
      aria-label={`${row.fullLabel}, ${formatPercent(row.share)}, ${formatMetric(metric, row.value)}`}
      disabled={!interactive}
      onPress={() => onActiveChange(highlighted ? null : row.id)}
      onHoverIn={() => {
        if (interactive) onActiveChange(row.id);
      }}
      onHoverOut={() => onClearActive(row.id)}
      onFocus={() => {
        if (interactive) onActiveChange(row.id);
      }}
      onBlur={() => onClearActive(row.id)}
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: space(2),
        minHeight: compact ? 36 : 28,
        paddingHorizontal: space(1.5),
        paddingVertical: space(1),
        borderRadius: RADIUS.sm,
        backgroundColor: highlighted ? theme.colors.surface1 : "transparent",
        opacity: dimmed || !interactive ? 0.45 : 1,
      }}
    >
      <Text
        style={[
          text.label,
          {
            width: 28,
            color: highlighted ? theme.colors.foreground : theme.colors.foregroundMuted,
            fontWeight: highlighted ? WEIGHT.medium : WEIGHT.normal,
          },
        ]}
      >
        {row.label}
      </Text>
      <View
        aria-hidden
        style={{
          flex: 1,
          minWidth: 0,
          height: 8,
          borderRadius: 4,
          backgroundColor: theme.colors.surface2,
          overflow: "hidden",
        }}
      >
        {row.value > 0 ? (
          <View
            style={{
              height: "100%",
              width: `${row.ratio * 100}%`,
              minWidth: 4,
              borderRadius: 4,
              backgroundColor: theme.colors.accent,
            }}
          />
        ) : null}
      </View>
      <Text
        style={[
          text.label,
          {
            color: interactive ? theme.colors.foreground : theme.colors.foregroundMuted,
            fontWeight: interactive ? WEIGHT.medium : WEIGHT.normal,
            fontVariant: TABULAR,
            minWidth: 52,
            textAlign: "right",
            flexShrink: 0,
          },
        ]}
      >
        {formatMetric(metric, row.value)}
      </Text>
      <Text
        style={[
          text.label,
          {
            color: theme.colors.foregroundMuted,
            fontVariant: TABULAR,
            minWidth: 36,
            textAlign: "right",
            flexShrink: 0,
            ...TEXT["2xs"],
          },
        ]}
      >
        {formatPercent(row.share)}
      </Text>
    </Pressable>
  );
}

export function WeekdayChart({
  theme,
  metric,
  summary,
  compact = false,
  activeId,
  onActiveChange,
  onClearActive = () => onActiveChange(null),
}: WeekdayChartProps) {
  if (summary.rows.length === 0 || summary.total <= 0) return null;
  const text = textStyles(theme);
  return (
    <View style={{ gap: space(2) }}>
      <View
        style={{
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
          paddingHorizontal: space(1.5),
        }}
      >
        <Text style={text.label}>By day of week</Text>
        <Text
          style={[
            text.label,
            { color: theme.colors.foreground, fontWeight: WEIGHT.medium, fontVariant: TABULAR },
          ]}
        >
          {formatMetric(metric, summary.total)}
        </Text>
      </View>
      <View role="list" aria-label="Day of week share breakdown" style={{ gap: space(0.5) }}>
        {summary.rows.map((row) => {
          const highlighted = activeId === row.id;
          return (
            <WeekdayBarRow
              key={row.id}
              theme={theme}
              metric={metric}
              row={row}
              compact={compact}
              highlighted={highlighted}
              dimmed={activeId !== null && !highlighted}
              onActiveChange={onActiveChange}
              onClearActive={onClearActive}
            />
          );
        })}
      </View>
    </View>
  );
}
