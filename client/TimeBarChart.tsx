import type { PluginTheme } from "@getpaseo/plugin";
import { Icon } from "@getpaseo/plugin/client/ui";
import { memo, type ReactNode, useCallback, useRef } from "react";
import { Pressable, Text, View } from "react-native";
import type { UsageMetric } from "./aggregate.js";
import { formatMetric, formatPercent } from "./format.js";
import { chartPalette } from "./palette.js";
import { GAP, ICON, RADIUS, roles, space } from "./scale.js";
import { figures, font, row as rowStyle, spread } from "./style.js";
import type { RowExtremum } from "./timeBuckets.js";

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

export function weekdayBarColor(theme: PluginTheme, extremum: RowExtremum): string {
  return extremum === null ? roles(theme).accent : chartPalette(theme)[extremum].bar;
}

function ExtremumBadge({
  theme,
  extremum,
}: {
  readonly theme: PluginTheme;
  readonly extremum: RowExtremum;
}) {
  if (extremum === null) return null;
  const { badgeBg, icon } = chartPalette(theme)[extremum];
  return (
    <View
      style={{
        width: 18,
        height: 18,
        borderRadius: RADIUS.full,
        backgroundColor: badgeBg,
        alignItems: "center",
        justifyContent: "center",
        flexShrink: 0,
      }}
    >
      <Icon name={extremum === "peak" ? "Crown" : "ArrowDown"} size={ICON["3"]} color={icon} />
    </View>
  );
}

const ARIA_NOTE = { peak: ", highest", lowest: ", lowest" };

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
}: Pick<TimeBarChartProps<Id>, "theme" | "metric" | "layout" | "onActiveChange"> & {
  readonly row: TimeBarRow<Id>;
  readonly compact: boolean;
  readonly highlighted: boolean;
  readonly dimmed: boolean;
  readonly onClearActive: (id: Id) => void;
}) {
  // Snapshot highlight state on press-in because touch fires focus before click on web.
  const highlightedBeforePress = useRef<boolean | null>(null);
  const { foreground, muted, hover, track } = roles(theme);
  const { id, value, extremum } = row;
  const inline = layout === "inline";
  const interactive = value > 0;
  const emphasized = highlighted || extremum === "peak";
  const amount = formatMetric(metric, value);
  const share = formatPercent(row.share);
  const activate = interactive ? () => onActiveChange(id) : undefined;
  const clear = () => onClearActive(id);

  const name = (
    <>
      <Text
        numberOfLines={1}
        style={font(
          (inline ? emphasized : interactive) ? foreground : muted,
          "xs",
          emphasized ? "medium" : "normal",
          inline ? undefined : { flexShrink: 1 },
        )}
      >
        {row.label}
        {!inline && row.sublabel ? (
          <Text style={figures(muted, "2xs", "normal")}>{` ${row.sublabel}`}</Text>
        ) : null}
      </Text>
      <ExtremumBadge theme={theme} extremum={extremum} />
    </>
  );
  const readout = (
    <>
      <Text
        style={figures(interactive ? foreground : muted, "xs", interactive ? "medium" : "normal", {
          minWidth: 52,
          textAlign: "right",
          flexShrink: 0,
        })}
      >
        {amount}
      </Text>
      <Text
        style={figures(muted, "2xs", undefined, {
          minWidth: 36,
          textAlign: "right",
          flexShrink: 0,
        })}
      >
        {share}
      </Text>
    </>
  );
  const bar = (
    <View
      aria-hidden
      style={{
        ...(inline ? { flex: 1, minWidth: 0 } : { width: "100%" }),
        height: 8,
        borderRadius: RADIUS.sm,
        backgroundColor: track,
        overflow: "hidden",
      }}
    >
      {interactive ? (
        <View
          style={{
            height: "100%",
            width: `${row.ratio * 100}%`,
            minWidth: 4,
            borderRadius: RADIUS.sm,
            backgroundColor: row.barColor,
          }}
        />
      ) : null}
    </View>
  );
  return (
    <Pressable
      role="listitem"
      aria-label={`${row.fullLabel}, ${share}, ${amount}${extremum ? ARIA_NOTE[extremum] : ""}`}
      disabled={!interactive}
      onPressIn={() => {
        highlightedBeforePress.current = highlighted;
      }}
      onPress={() => {
        const wasHighlighted = highlightedBeforePress.current ?? highlighted;
        highlightedBeforePress.current = null;
        onActiveChange(wasHighlighted ? null : id);
      }}
      onHoverIn={activate}
      onHoverOut={clear}
      onFocus={activate}
      onBlur={clear}
      style={[
        inline
          ? rowStyle(GAP.related, { paddingVertical: space(1) })
          : { gap: GAP.inline, paddingVertical: space(2) },
        {
          minHeight: compact ? 36 : 28,
          paddingHorizontal: space(1),
          borderRadius: RADIUS.sm,
          backgroundColor: highlighted ? hover : "transparent",
          opacity: dimmed || !interactive ? 0.45 : 1,
        },
      ]}
    >
      {inline ? (
        <>
          <View style={spread(GAP.inline, { width: 48, flexShrink: 0 })}>{name}</View>
          {bar}
          {readout}
        </>
      ) : (
        <>
          <View style={spread(GAP.related)}>
            <View style={rowStyle(GAP.inline, { flexShrink: 1, minWidth: 0 })}>{name}</View>
            <View style={rowStyle(GAP.inline, { flexShrink: 0 })}>{readout}</View>
          </View>
          {bar}
        </>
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
  const clearAny = useCallback(() => onActiveChange(null), [onActiveChange]);
  if (rows.length === 0 || total <= 0) return null;
  const role = roles(theme);
  return (
    <View style={{ gap: GAP.related }}>
      <View style={spread(0, { paddingHorizontal: space(1) })}>
        <Text style={font(role.muted, "xs")}>{title}</Text>
        <Text style={figures(role.foreground, "xs", "medium")}>{formatMetric(metric, total)}</Text>
      </View>
      <View role="list" aria-label={listLabel} style={{ gap: GAP.inline }}>
        {rows.map((row) => (
          <TimeBarRowView
            key={row.id}
            theme={theme}
            metric={metric}
            row={row}
            layout={layout}
            compact={compact}
            highlighted={activeId === row.id}
            dimmed={activeId !== null && activeId !== row.id}
            onActiveChange={onActiveChange}
            onClearActive={onClearActive ?? clearAny}
          />
        ))}
      </View>
      {footer}
    </View>
  );
}

export const TimeBarChart = memo(TimeBarChartInner) as typeof TimeBarChartInner;
