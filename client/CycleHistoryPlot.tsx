// The current cycle of one account against an even pace, and where the average rate of use leads.
import type { PluginTheme } from "@getpaseo/plugin";
import { memo, useMemo } from "react";
import { type LayoutChangeEvent, Text, View } from "react-native";
import type { ChartStyle } from "./chart.js";
import {
  type CycleBarSlot,
  type CycleChartGeometry,
  cycleChartSvg,
  cycleSlotIndexAt,
  PACE_WARNING_DELTA_PCT,
} from "./cycleChart.js";
import { formatShortTime } from "./format.js";
import { withAlpha } from "./glass.js";
import {
  BAR_COLUMN,
  type BarState,
  BarTrack,
  DashedBar,
  EstimateDot,
  EstimateNote,
  GridLines,
  PlotFrame,
  SolidBar,
  WINDOW_LOOK as LOOK,
} from "./HistoryPlot.js";
import { type LimitDisplayMode, limitDisplayPercent } from "./limits.js";
import {
  ChartTooltip,
  PlotArea,
  SvgPlotLayer,
  TooltipDate,
  TooltipRow,
  UprightLine,
  useChartPointer,
} from "./plot.js";
import { resetReasonVisual } from "./quotaChart.js";
import { formatShortDate, formatShortDateTime } from "./quotaSnapshots.js";
import { GAP, RADIUS, roles, WEIGHT } from "./scale.js";
import { figures, font, row, spread } from "./style.js";

const DAY_MS = 24 * 60 * 60 * 1000;
const signed = (pct: number) => `${pct > 0 ? "+" : ""}${pct}%`;
const tenth = (value: number) => Math.round(value * 10) / 10;
const barHeight = (pct: number, least: number) =>
  Math.max(least, Math.round((pct / 100) * LOOK.height));

interface CyclePlotProps {
  readonly theme: PluginTheme;
  readonly windowId: string;
  readonly windowLabel: string;
  readonly mode: ChartStyle;
  readonly displayMode: LimitDisplayMode;
  readonly color: string;
  readonly geometry: CycleChartGeometry;
  readonly plotWidth: number;
  readonly onPlotLayout: (event: LayoutChangeEvent) => void;
}

const CycleBar = memo(function CycleBar({
  theme,
  displayMode,
  color,
  forecastColor,
  slot,
  width,
  dimmed,
  hovered,
}: BarState<CycleBarSlot> &
  Pick<CyclePlotProps, "theme" | "displayMode" | "color"> & { readonly forecastColor: string }) {
  const role = roles(theme);
  const { isFuture, remainingPct, projectedRemainingPct } = slot;
  const barColor = slot.aheadOfPace ? role.warning : color;
  const pace = limitDisplayPercent(slot.paceRemainingPct, displayMode);
  const paceHeight = pace > 0 ? barHeight(pace, 2) : 0;
  const height =
    remainingPct === null ? 0 : barHeight(limitDisplayPercent(remainingPct, displayMode), 4);
  const forecast =
    projectedRemainingPct === null ? null : limitDisplayPercent(projectedRemainingPct, displayMode);
  const sides = { borderWidth: 1, borderTopWidth: 1.5, borderBottomWidth: 0 };
  return (
    <View style={{ ...BAR_COLUMN, opacity: dimmed ? LOOK.dimmed : 1 }}>
      {paceHeight > 0 ? (
        <View
          style={{
            position: "absolute",
            left: 0,
            right: 0,
            bottom: 0,
            height: paceHeight,
            borderTopLeftRadius: RADIUS.xs,
            borderTopRightRadius: RADIUS.xs,
            borderTopWidth: 1.5,
            borderTopColor: withAlpha(role.muted, isFuture ? 0.48 : 0.62),
            backgroundColor: withAlpha(role.foreground, isFuture ? 0.12 : 0.14),
          }}
        />
      ) : null}
      {height > 0 && slot.estimated ? (
        <DashedBar
          color={barColor}
          height={height}
          width={width}
          fill={0.06}
          hatch={0.28}
          edges={{
            ...sides,
            borderColor: withAlpha(barColor, 0.34),
            borderTopColor: withAlpha(barColor, 0.7),
          }}
        />
      ) : null}
      {height > 0 && !slot.estimated ? (
        <SolidBar color={barColor} height={height} opacity={hovered ? 0.96 : 0.82} />
      ) : null}
      {forecast !== null && forecast > 0 ? (
        <DashedBar
          color={forecastColor}
          height={barHeight(forecast, 4)}
          width={width}
          fill={hovered ? 0.14 : 0.05}
          edges={{
            ...sides,
            borderColor: withAlpha(forecastColor, hovered ? 0.62 : 0.32),
            borderTopColor: withAlpha(forecastColor, hovered ? 0.88 : 0.6),
          }}
        />
      ) : null}
      {forecast === 0 ? (
        <View
          style={{
            height: 3,
            borderRadius: RADIUS.full,
            backgroundColor: withAlpha(forecastColor, hovered ? 0.7 : 0.45),
          }}
        />
      ) : null}
      {!slot.estimated && paceHeight >= 4 && height > paceHeight + 2 ? (
        <View
          style={{
            position: "absolute",
            left: 0,
            right: 0,
            bottom: paceHeight - 1,
            height: 1.5,
            backgroundColor: withAlpha(role.background, 0.88),
          }}
        />
      ) : null}
    </View>
  );
});

const CycleValues = memo(function CycleValues({
  theme,
  displayMode,
  color,
  geometry: { bounds, projection },
  slot,
}: Pick<CyclePlotProps, "theme" | "displayMode" | "color" | "geometry"> & {
  readonly slot: CycleBarSlot;
}) {
  const role = roles(theme);
  const { isFuture, estimated, resetReason } = slot;
  const used = displayMode === "used";
  const percentOf = (pct: number) => limitDisplayPercent(Math.round(pct), displayMode);
  const value = isFuture ? slot.projectedRemainingPct : slot.remainingPct;
  const shown = value === null ? null : percentOf(value);
  const pace = percentOf(slot.paceRemainingPct);
  const delta = shown === null ? 0 : shown - pace;
  const warns = isFuture ? projection?.kind === "runs_out" : slot.aheadOfPace;
  const uncertain = isFuture || estimated;
  const formatTime = bounds.durationMs <= DAY_MS ? formatShortTime : formatShortDateTime;
  const reset = resetReason && resetReasonVisual(resetReason, theme);
  const observedLabel = used ? "Used" : "Remaining";
  const projectedLabel = used ? "Projected used" : "Projected left";
  return (
    <>
      <TooltipDate theme={theme}>
        {`${formatTime(slot.startMs)} – ${formatTime(slot.endMs)}`}
      </TooltipDate>
      {isFuture && shown === null ? null : (
        <TooltipRow
          theme={theme}
          mark={
            <EstimateDot theme={theme} color={warns ? role.warning : color} estimated={uncertain} />
          }
          label={isFuture ? projectedLabel : observedLabel}
        >
          <Text style={figures(role.foreground, "label")}>
            {shown === null ? "—" : `${uncertain ? "~" : ""}${shown}%`}
          </Text>
        </TooltipRow>
      )}
      <TooltipRow theme={theme} label="Pace">
        <View style={row(GAP.inline)}>
          <Text style={figures(role.foreground, "label")}>{`${pace}%`}</Text>
          {Math.abs(delta) > PACE_WARNING_DELTA_PCT ? (
            <Text
              style={figures(warns ? role.warning : role.muted, "caption", {
                fontWeight: WEIGHT.semibold,
              })}
            >
              {signed(delta)}
            </Text>
          ) : null}
        </View>
      </TooltipRow>
      {reset ? (
        <Text style={font(reset.color, "caption", { fontWeight: WEIGHT.medium })}>
          {reset.legendLabel}
        </Text>
      ) : null}
      {estimated ? <EstimateNote theme={theme} /> : null}
      {isFuture ? (
        <Text style={font(role.muted, "caption")}>
          {shown === null ? "Upcoming in current cycle" : "Projected at current pace"}
        </Text>
      ) : null}
    </>
  );
});

const CycleBars = memo(function CycleBars({
  theme,
  displayMode,
  color,
  geometry: { slots, nowX, projection },
  plotWidth,
  active,
}: CyclePlotProps & { readonly active: number | null }) {
  const { foreground, warning } = roles(theme);
  const forecastColor = projection?.kind === "runs_out" ? warning : color;
  return (
    <>
      <BarTrack width={plotWidth} slots={slots} active={active}>
        {(bar) => (
          <CycleBar
            {...bar}
            theme={theme}
            displayMode={displayMode}
            color={color}
            forecastColor={forecastColor}
          />
        )}
      </BarTrack>
      {plotWidth > 0 ? <UprightLine x={tenth(nowX)} color={withAlpha(foreground, 0.35)} /> : null}
    </>
  );
});

/** Only this part renders again while the pointer moves. */
const CyclePlotBody = memo(function CyclePlotBody(props: CyclePlotProps) {
  const { theme, windowId, mode, displayMode, color, geometry, plotWidth } = props;
  const { bounds, slots } = geometry;
  const role = roles(theme);
  const line = mode === "line";
  const pointer = useChartPointer({
    width: plotWidth,
    count: slots.length,
    layout: "slots",
    resetKey: [mode, displayMode, bounds.startMs, bounds.endMs].join(" "),
    onLayout: props.onPlotLayout,
  });
  const { shown } = pointer;
  const active = shown && (line ? cycleSlotIndexAt(shown.x, geometry) : shown.index);
  const slot = active === null ? undefined : slots[active];
  const svgs = useMemo(
    () =>
      line && plotWidth > 0
        ? [
            cycleChartSvg(geometry, {
              series: color,
              foreground: role.foreground,
              warning: role.warning,
              surface: role.background,
              bonus: role.success,
              credit: role.accent,
            }),
          ]
        : [],
    [line, plotWidth, geometry, color, theme],
  );
  return (
    <PlotArea
      pointer={pointer}
      label={`${props.windowLabel} current cycle pace chart`}
      testID={`window-history-plot-${windowId}`}
      style={{ flex: 1 }}
      tooltip={
        shown && slot && plotWidth > 0 ? (
          <ChartTooltip
            theme={theme}
            pointer={shown}
            plot={{ width: plotWidth, height: LOOK.height }}
          >
            <CycleValues
              theme={theme}
              displayMode={displayMode}
              color={color}
              geometry={geometry}
              slot={slot}
            />
          </ChartTooltip>
        ) : null
      }
    >
      <GridLines theme={theme} look={LOOK} />
      {line ? (
        <SvgPlotLayer width={plotWidth} height={LOOK.height} svgs={svgs} color={color} />
      ) : (
        <CycleBars {...props} active={active} />
      )}
      {line && slot && plotWidth > 0 ? (
        <UprightLine
          testID={`cycle-hover-guide-${windowId}`}
          x={tenth(slot.x)}
          color={withAlpha(role.muted, 0.45)}
        />
      ) : null}
    </PlotArea>
  );
});

export const CycleHistoryPlot = memo(function CycleHistoryPlot(
  props: CyclePlotProps & { readonly compact: boolean },
) {
  const { theme, compact, displayMode, geometry, plotWidth } = props;
  const { bounds, projection, nowX, aheadOfPacePct } = geometry;
  const role = roles(theme);
  const used = displayMode === "used";
  const pace = limitDisplayPercent(geometry.paceNowRemainingPct, displayMode);
  const formatTick = bounds.durationMs <= DAY_MS ? formatShortTime : formatShortDate;
  const statusText = (warns: boolean, flexShrink: number) =>
    figures(warns ? role.warning : role.muted, "caption", {
      fontWeight: WEIGHT[warns ? "semibold" : "medium"],
      flexShrink,
    });
  const outlook = () => {
    if (projection?.kind === "runs_out") {
      return `${compact ? "✕" : "Runs out"} ${formatTick(projection.atMs)}`;
    }
    if (!projection) return "";
    const pct = limitDisplayPercent(projection.projectedRemainingPct, displayMode);
    const word = used ? "used " : "left ";
    return `~${pct}% ${compact ? "" : word}at reset`;
  };
  const nowShare = nowX / plotWidth;
  const tick = figures(role.muted, "caption");
  return (
    <PlotFrame
      theme={theme}
      look={LOOK}
      strip={
        <View style={spread(GAP.related, { flex: 1 })}>
          <Text numberOfLines={1} style={statusText(aheadOfPacePct > PACE_WARNING_DELTA_PCT, 1)}>
            {Math.abs(aheadOfPacePct) > PACE_WARNING_DELTA_PCT
              ? `Pace ${pace}% (${signed(used ? aheadOfPacePct : -aheadOfPacePct)})`
              : `On pace (${pace}%)`}
          </Text>
          {projection ? (
            <Text numberOfLines={1} style={statusText(projection.kind === "runs_out", 0)}>
              {outlook()}
            </Text>
          ) : null}
        </View>
      }
      ticks={
        <>
          <Text style={tick}>{formatTick(bounds.startMs)}</Text>
          {plotWidth >= 140 && nowShare > 0.22 && nowShare < 0.78 ? (
            <Text
              style={font(role.foreground, "caption", {
                fontWeight: WEIGHT.medium,
                position: "absolute",
                left: nowX - 12,
              })}
            >
              Now
            </Text>
          ) : null}
          <Text style={tick}>{`↻ ${formatTick(bounds.endMs)}`}</Text>
        </>
      }
    >
      <CyclePlotBody {...props} />
    </PlotFrame>
  );
});
