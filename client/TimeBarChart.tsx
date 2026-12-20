import type { PluginTheme } from "@getpaseo/plugin";
import { Icon } from "@getpaseo/plugin/client/ui";
import { memo, type ReactNode, useCallback, useRef } from "react";
import { Platform, Pressable, Text, View } from "react-native";
import type { UsageMetric } from "./aggregate.js";
import { formatMetric, formatPercent } from "./format.js";
import { isDarkColor } from "./glass.js";
import { RADIUS, space, TABULAR, TEXT, WEIGHT } from "./scale.js";
import type { RowExtremum } from "./timeBuckets.js";
import { textStyles } from "./ui.js";

interface ExtremumPalette {
  readonly bar: string;
  readonly icon: string;
  readonly badgeBg: string;
}

const LIGHT_EXTREMUM: Readonly<Record<"peak" | "lowest", ExtremumPalette>> = {
  peak: { bar: "#d48806", icon: "#9a5504", badgeBg: "rgba(212, 136, 6, 0.16)" },
  lowest: { bar: "#178577", icon: "#0d6b61", badgeBg: "rgba(23, 133, 119, 0.15)" },
};

const DARK_EXTREMUM: Readonly<Record<"peak" | "lowest", ExtremumPalette>> = {
  peak: { bar: "#eab308", icon: "#fbbf24", badgeBg: "rgba(251, 191, 36, 0.18)" },
  lowest: { bar: "#2dd4bf", icon: "#5eead4", badgeBg: "rgba(45, 212, 191, 0.18)" },
};

const POINTER = Platform.OS === "web" ? ({ cursor: "pointer" } as const) : null;

export interface TimeBarRow<Id extends string = string> {
  readonly id: Id;
  readonly label: string;
  readonly sublabel?: string;
  readonly fullLabel: string;
  readonly value: number;
  readonly share: number;
  readonly ratio: number;
  readonly barColor: string;
  readonly extremum: RowExtremum;
}

export interface TimeBarChartProps<Id extends string = string> {
  readonly theme: PluginTheme;
  readonly metric: UsageMetric;
  readonly title: string;
  readonly listLabel: string;
  readonly total: number;
  readonly rows: readonly TimeBarRow<Id>[];
  readonly layout: "inline" | "stacked";
  readonly compact?: boolean;
  readonly activeId: Id | null;
  readonly onActiveChange: (id: Id | null) => void;
  readonly onClearActive?: (id: Id) => void;
  readonly footer?: ReactNode;
}

function extremumPalette(theme: PluginTheme, extremum: "peak" | "lowest"): ExtremumPalette {
  return (isDarkColor(theme.colors.surface0) ? DARK_EXTREMUM : LIGHT_EXTREMUM)[extremum];
}

export function weekdayBarColor(theme: PluginTheme, extremum: RowExtremum): string {
  if (extremum === null) return theme.colors.accent;
  return extremumPalette(theme, extremum).bar;
}

function extremumAriaSuffix(extremum: RowExtremum): string {
  if (extremum === "peak") return ", highest";
  if (extremum === "lowest") return ", lowest";
  return "";
}

function ExtremumBadge({
  theme,
  extremum,
}: {
  readonly theme: PluginTheme;
  readonly extremum: RowExtremum;
}) {
  if (extremum === null) return null;
  const palette = extremumPalette(theme, extremum);
  return (
    <View
      style={{
        width: 18,
        height: 18,
        borderRadius: RADIUS.full,
        backgroundColor: palette.badgeBg,
        alignItems: "center",
        justifyContent: "center",
        flexShrink: 0,
      }}
    >
      <Icon
        name={extremum === "peak" ? "Crown" : "ArrowDown"}
        size={12}
        color={palette.icon}
      />
    </View>
  );
}

function BarTrack({
  theme,
  ratio,
  color,
  positive,
  flex,
}: {
  readonly theme: PluginTheme;
  readonly ratio: number;
  readonly color: string;
  readonly positive: boolean;
  readonly flex: boolean;
}) {
  return (
    <View
      aria-hidden
      style={{
        ...(flex ? { flex: 1, minWidth: 0 } : { width: "100%" }),
        height: 8,
        borderRadius: 4,
        backgroundColor: theme.colors.surface2,
        overflow: "hidden",
      }}
    >
      {positive ? (
        <View
          style={{
            height: "100%",
            width: `${ratio * 100}%`,
            minWidth: 4,
            borderRadius: 4,
            backgroundColor: color,
          }}
        />
      ) : null}
    </View>
  );
}

const ROW_LAYOUT_STYLE = {
  inline: {
    flexDirection: "row" as const,
    alignItems: "center" as const,
    gap: space(2),
    paddingVertical: space(1),
  },
  stacked: {
    flexDirection: "column" as const,
    alignItems: "stretch" as const,
    gap: space(1.5),
    paddingVertical: space(1.5),
  },
} as const;

function rowContainerStyle(
  theme: PluginTheme,
  layout: "inline" | "stacked",
  compact: boolean,
  highlighted: boolean,
  dimmed: boolean,
  interactive: boolean,
) {
  return [
    {
      ...ROW_LAYOUT_STYLE[layout],
      minHeight: compact ? 36 : 28,
      paddingHorizontal: space(1.5),
      borderRadius: RADIUS.sm,
      backgroundColor: highlighted ? theme.colors.surface1 : "transparent",
      opacity: dimmed || !interactive ? 0.45 : 1,
    },
    interactive ? POINTER : null,
  ];
}

function ValueReadout({
  theme,
  metric,
  value,
  share,
  interactive,
}: {
  readonly theme: PluginTheme;
  readonly metric: UsageMetric;
  readonly value: number;
  readonly share: number;
  readonly interactive: boolean;
}) {
  const text = textStyles(theme);
  return (
    <>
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
        {formatMetric(metric, value)}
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
        {formatPercent(share)}
      </Text>
    </>
  );
}

function InlineBarContent<Id extends string>({
  theme,
  metric,
  row,
  interactive,
  emphasized,
}: {
  readonly theme: PluginTheme;
  readonly metric: UsageMetric;
  readonly row: TimeBarRow<Id>;
  readonly interactive: boolean;
  readonly emphasized: boolean;
}) {
  const text = textStyles(theme);
  return (
    <>
      <View
        style={{
          width: 48,
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
          gap: space(1),
          flexShrink: 0,
        }}
      >
        <Text
          numberOfLines={1}
          style={[
            text.label,
            {
              color: emphasized ? theme.colors.foreground : theme.colors.foregroundMuted,
              fontWeight: emphasized ? WEIGHT.medium : WEIGHT.normal,
            },
          ]}
        >
          {row.label}
        </Text>
        <ExtremumBadge theme={theme} extremum={row.extremum} />
      </View>
      <BarTrack theme={theme} ratio={row.ratio} color={row.barColor} positive={interactive} flex />
      <ValueReadout
        theme={theme}
        metric={metric}
        value={row.value}
        share={row.share}
        interactive={interactive}
      />
    </>
  );
}

function StackedBarContent<Id extends string>({
  theme,
  metric,
  row,
  interactive,
  emphasized,
}: {
  readonly theme: PluginTheme;
  readonly metric: UsageMetric;
  readonly row: TimeBarRow<Id>;
  readonly interactive: boolean;
  readonly emphasized: boolean;
}) {
  const text = textStyles(theme);
  return (
    <>
      <View
        style={{
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
          gap: space(2),
        }}
      >
        <View
          style={{
            flexDirection: "row",
            alignItems: "center",
            gap: space(1),
            flexShrink: 1,
            minWidth: 0,
          }}
        >
          <Text
            numberOfLines={1}
            style={[
              text.label,
              {
                color: interactive ? theme.colors.foreground : theme.colors.foregroundMuted,
                fontWeight: emphasized ? WEIGHT.medium : WEIGHT.normal,
                flexShrink: 1,
              },
            ]}
          >
            {row.label}
            {row.sublabel ? (
              <Text
                style={{
                  color: theme.colors.foregroundMuted,
                  ...TEXT["2xs"],
                  fontWeight: WEIGHT.normal,
                  fontVariant: TABULAR,
                }}
              >
                {` ${row.sublabel}`}
              </Text>
            ) : null}
          </Text>
          <ExtremumBadge theme={theme} extremum={row.extremum} />
        </View>
        <View style={{ flexDirection: "row", alignItems: "center", gap: space(1.5), flexShrink: 0 }}>
          <ValueReadout
            theme={theme}
            metric={metric}
            value={row.value}
            share={row.share}
            interactive={interactive}
          />
        </View>
      </View>
      <BarTrack
        theme={theme}
        ratio={row.ratio}
        color={row.barColor}
        positive={interactive}
        flex={false}
      />
    </>
  );
}

function TimeBarRowViewInner<Id extends string>({
  theme,
  metric,
  row,
  layout,
  compact,
  highlighted,
  dimmed,
  onActiveChange,
  onClearActive,
}: {
  readonly theme: PluginTheme;
  readonly metric: UsageMetric;
  readonly row: TimeBarRow<Id>;
  readonly layout: "inline" | "stacked";
  readonly compact: boolean;
  readonly highlighted: boolean;
  readonly dimmed: boolean;
  readonly onActiveChange: (id: Id | null) => void;
  readonly onClearActive: (id: Id) => void;
}) {
  // Snapshot highlight state on press-in because touch fires focus before click on web.
  const highlightedBeforePress = useRef<boolean | null>(null);
  const interactive = row.value > 0;
  const activate = () => onActiveChange(row.id);
  const clear = () => onClearActive(row.id);
  const emphasized = highlighted || row.extremum === "peak";
  const handlePress = () => {
    const wasHighlighted = highlightedBeforePress.current ?? highlighted;
    highlightedBeforePress.current = null;
    onActiveChange(wasHighlighted ? null : row.id);
  };
  return (
    <Pressable
      role="listitem"
      aria-label={`${row.fullLabel}, ${formatPercent(row.share)}, ${formatMetric(metric, row.value)}${extremumAriaSuffix(row.extremum)}`}
      disabled={!interactive}
      onPressIn={() => {
        highlightedBeforePress.current = highlighted;
      }}
      onPress={handlePress}
      onHoverIn={interactive ? activate : undefined}
      onHoverOut={clear}
      onFocus={interactive ? activate : undefined}
      onBlur={clear}
      style={rowContainerStyle(theme, layout, compact, highlighted, dimmed, interactive)}
    >
      {layout === "inline" ? (
        <InlineBarContent
          theme={theme}
          metric={metric}
          row={row}
          interactive={interactive}
          emphasized={emphasized}
        />
      ) : (
        <StackedBarContent
          theme={theme}
          metric={metric}
          row={row}
          interactive={interactive}
          emphasized={emphasized}
        />
      )}
    </Pressable>
  );
}

const TimeBarRowView = memo(TimeBarRowViewInner) as typeof TimeBarRowViewInner;

function TimeBarChartInner<Id extends string>({
  theme,
  metric,
  title,
  listLabel,
  total,
  rows,
  layout,
  compact = false,
  activeId,
  onActiveChange,
  onClearActive,
  footer,
}: TimeBarChartProps<Id>) {
  const defaultClearActive = useCallback(() => onActiveChange(null), [onActiveChange]);
  const clearActive = onClearActive ?? defaultClearActive;
  if (rows.length === 0 || total <= 0) return null;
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
        <Text style={text.label}>{title}</Text>
        <Text
          style={[
            text.label,
            { color: theme.colors.foreground, fontWeight: WEIGHT.medium, fontVariant: TABULAR },
          ]}
        >
          {formatMetric(metric, total)}
        </Text>
      </View>
      <View role="list" aria-label={listLabel} style={{ gap: space(0.5) }}>
        {rows.map((row) => {
          const highlighted = activeId === row.id;
          return (
            <TimeBarRowView
              key={row.id}
              theme={theme}
              metric={metric}
              row={row}
              layout={layout}
              compact={compact}
              highlighted={highlighted}
              dimmed={activeId !== null && !highlighted}
              onActiveChange={onActiveChange}
              onClearActive={clearActive}
            />
          );
        })}
      </View>
      {footer}
    </View>
  );
}

export const TimeBarChart = memo(TimeBarChartInner) as typeof TimeBarChartInner;
