import type { PluginTheme } from "@getpaseo/plugin";
import { memo, useCallback, useEffect, useMemo, useState } from "react";
import { type LayoutChangeEvent, Platform, Pressable, Text, View } from "react-native";
import { chartCanvasSide, tooltipPlacement } from "./chart.js";
import {
  cycleChartSvg,
  cycleSlotIndexAt,
  type CycleBarSlot,
  type CycleChartGeometry,
} from "./cycleChart.js";
import { glassStyle, withAlpha } from "./glass.js";
import { limitDisplayPercent, type LimitDisplayMode } from "./limits.js";
import { resetReasonVisual } from "./quotaChart.js";
import { formatShortDate, formatShortDateTime } from "./quotaSnapshots.js";
import { RADIUS, TABULAR, TEXT, WEIGHT } from "./scale.js";
import { HatchFill, SvgIconLeaf } from "./SvgIconLeaf.js";
import { type Pointer, useChartPointer } from "./UsageChart.js";

export const INLINE_PLOT_HEIGHT = 136;
export const Y_AXIS_WIDTH = 36;
export const RESET_STRIP_HEIGHT = 16;
export const X_AXIS_HEIGHT = 16;
export const CHART_GAP = 4;
export const CHART_BODY_HEIGHT =
  RESET_STRIP_HEIGHT + CHART_GAP + INLINE_PLOT_HEIGHT + CHART_GAP + X_AXIS_HEIGHT;

const SHORT_CYCLE_AXIS_MS = 24 * 60 * 60 * 1000;
const PACE_WARNING_DELTA_PCT = 5;

export function formatShortTime(timestampMs: number): string {
  return new Date(timestampMs).toLocaleTimeString(undefined, {
    hour: "numeric",
    minute: "2-digit",
  });
}

function formatCycleTick(timestampMs: number, durationMs: number): string {
  return durationMs <= SHORT_CYCLE_AXIS_MS
    ? formatShortTime(timestampMs)
    : formatShortDate(timestampMs);
}

function formatCycleRange(startMs: number, endMs: number, durationMs: number): string {
  if (durationMs <= SHORT_CYCLE_AXIS_MS) {
    return `${formatShortTime(startMs)} – ${formatShortTime(endMs)}`;
  }
  return `${formatShortDateTime(startMs)} – ${formatShortDateTime(endMs)}`;
}

export const GridLines = memo(function GridLines({ theme }: { readonly theme: PluginTheme }) {
  return (
    <>
      {[0, 0.5, 1].map((pos) => (
        <View
          key={`grid-${pos}`}
          pointerEvents="none"
          style={{
            position: "absolute",
            left: 0,
            right: 0,
            top: pos === 1 ? INLINE_PLOT_HEIGHT - 1 : Math.round(pos * INLINE_PLOT_HEIGHT),
            height: 1,
            backgroundColor: theme.colors.border,
            opacity: pos === 1 ? 0.8 : 0.4,
          }}
        />
      ))}
    </>
  );
});

export const RightYAxis = memo(function RightYAxis({ theme }: { readonly theme: PluginTheme }) {
  return (
    <View
      style={{
        width: Y_AXIS_WIDTH,
        paddingLeft: 6,
        justifyContent: "space-between",
        alignItems: "flex-end",
      }}
    >
      {["100%", "50%", "0%"].map((label) => (
        <Text
          key={label}
          style={{
            color: theme.colors.foregroundMuted,
            ...TEXT["2xs"],
            fontVariant: TABULAR,
          }}
        >
          {label}
        </Text>
      ))}
    </View>
  );
});

export const EstimatedBarFill = memo(function EstimatedBarFill({
  color,
  height,
  width = 24,
  sideBorder = false,
}: {
  readonly color: string;
  readonly height: number;
  readonly width?: number;
  readonly sideBorder?: boolean;
}) {
  const safeHeight = Math.max(4, height);
  return (
    <View
      style={{
        width: "100%",
        height: safeHeight,
        borderTopLeftRadius: 3,
        borderTopRightRadius: 3,
        borderWidth: sideBorder ? 1 : 0,
        borderBottomWidth: 0,
        borderTopWidth: 1.5,
        borderStyle: "dashed",
        borderColor: withAlpha(color, sideBorder ? 0.34 : 0.7),
        borderTopColor: withAlpha(color, 0.7),
        backgroundColor: withAlpha(color, 0.06),
        overflow: "hidden",
      }}
    >
      <HatchFill color={color} width={width} height={safeHeight} opacity={0.28} />
    </View>
  );
});

function FutureForecastBar({
  color,
  shownPct,
  hovered,
}: {
  readonly color: string;
  readonly shownPct: number;
  readonly hovered: boolean;
}) {
  if (shownPct <= 0) {
    return (
      <View
        style={{
          width: "100%",
          height: 3,
          borderRadius: 1.5,
          backgroundColor: withAlpha(color, hovered ? 0.7 : 0.45),
        }}
      />
    );
  }
  const heightPx = Math.max(4, Math.round((shownPct / 100) * INLINE_PLOT_HEIGHT));
  return (
    <View
      style={{
        width: "100%",
        height: heightPx,
        borderTopLeftRadius: 3,
        borderTopRightRadius: 3,
        borderWidth: 1,
        borderBottomWidth: 0,
        borderTopWidth: 1.5,
        borderStyle: "dashed",
        borderColor: withAlpha(color, hovered ? 0.62 : 0.32),
        borderTopColor: withAlpha(color, hovered ? 0.88 : 0.6),
        backgroundColor: withAlpha(color, hovered ? 0.14 : 0.05),
      }}
    />
  );
}

const CycleBarColumn = memo(function CycleBarColumn({
  theme,
  slot,
  displayMode,
  color,
  forecastColor,
  slotWidth,
  dimmed,
  hovered,
}: {
  readonly theme: PluginTheme;
  readonly slot: CycleBarSlot;
  readonly displayMode: LimitDisplayMode;
  readonly color: string;
  readonly forecastColor: string;
  readonly slotWidth: number;
  readonly dimmed: boolean;
  readonly hovered: boolean;
}) {
  const barColor = slot.aheadOfPace ? theme.colors.statusWarning : color;
  const shownPct =
    !slot.isFuture && slot.remainingPct !== null
      ? limitDisplayPercent(slot.remainingPct, displayMode)
      : null;
  const projectedShown =
    slot.isFuture && slot.projectedRemainingPct !== null
      ? limitDisplayPercent(slot.projectedRemainingPct, displayMode)
      : null;
  const paceShown = limitDisplayPercent(slot.paceRemainingPct, displayMode);
  const paceHeightPx =
    paceShown > 0 ? Math.max(2, Math.round((paceShown / 100) * INLINE_PLOT_HEIGHT)) : 0;
  const actualHeightPx =
    shownPct !== null ? Math.max(4, Math.round((shownPct / 100) * INLINE_PLOT_HEIGHT)) : 0;
  const showSolidPaceNotch =
    shownPct !== null &&
    !slot.estimated &&
    paceHeightPx >= 4 &&
    actualHeightPx > paceHeightPx + 2;

  return (
    <View
      style={{
        flex: 1,
        height: "100%",
        position: "relative",
        justifyContent: "flex-end",
        opacity: dimmed ? 0.55 : 1,
      }}
    >
      {paceHeightPx > 0 ? (
        <View
          pointerEvents="none"
          style={{
            position: "absolute",
            left: 0,
            right: 0,
            bottom: 0,
            height: paceHeightPx,
            borderTopLeftRadius: 2,
            borderTopRightRadius: 2,
            borderTopWidth: 1.5,
            borderTopColor: withAlpha(theme.colors.foregroundMuted, slot.isFuture ? 0.48 : 0.62),
            backgroundColor: withAlpha(theme.colors.foreground, slot.isFuture ? 0.12 : 0.14),
          }}
        />
      ) : null}
      {shownPct !== null ? (
        <View style={{ width: "100%", zIndex: 1 }}>
          {slot.estimated ? (
            <EstimatedBarFill color={barColor} height={actualHeightPx} width={slotWidth} sideBorder />
          ) : (
            <View
              style={{
                width: "100%",
                height: actualHeightPx,
                borderTopLeftRadius: 3,
                borderTopRightRadius: 3,
                backgroundColor: barColor,
                opacity: hovered ? 0.96 : 0.82,
              }}
            />
          )}
        </View>
      ) : projectedShown !== null ? (
        <View style={{ width: "100%", zIndex: 1 }}>
          <FutureForecastBar
            color={forecastColor}
            shownPct={projectedShown}
            hovered={hovered}
          />
        </View>
      ) : null}
      {showSolidPaceNotch ? (
        <View
          pointerEvents="none"
          style={{
            position: "absolute",
            left: 0,
            right: 0,
            bottom: paceHeightPx - 1,
            height: 1.5,
            zIndex: 2,
            backgroundColor: withAlpha(theme.colors.surface0, 0.88),
          }}
        />
      ) : null}
    </View>
  );
});

const CycleStatusStrip = memo(function CycleStatusStrip({
  theme,
  compact,
  geometry,
  displayMode,
}: {
  readonly theme: PluginTheme;
  readonly compact: boolean;
  readonly geometry: CycleChartGeometry;
  readonly displayMode: LimitDisplayMode;
}) {
  const shownPace = limitDisplayPercent(geometry.paceNowRemainingPct, displayMode);
  const signedDelta =
    displayMode === "used" ? geometry.aheadOfPacePct : -geometry.aheadOfPacePct;
  const aheadWarn = geometry.aheadOfPacePct > PACE_WARNING_DELTA_PCT;
  const paceSummary =
    Math.abs(geometry.aheadOfPacePct) > PACE_WARNING_DELTA_PCT
      ? `Pace ${shownPace}% (${signedDelta > 0 ? "+" : ""}${signedDelta}%)`
      : `On pace (${shownPace}%)`;

  let projectionLabel: string | null = null;
  let projectionWarn = false;
  if (geometry.projection?.kind === "runs_out") {
    projectionWarn = true;
    const at = formatCycleTick(geometry.projection.atMs, geometry.bounds.durationMs);
    projectionLabel = compact ? `✕ ${at}` : `Runs out ${at}`;
  } else if (geometry.projection?.kind === "headroom") {
    const pct = limitDisplayPercent(geometry.projection.projectedRemainingPct, displayMode);
    const word = displayMode === "used" ? "used" : "left";
    projectionLabel = compact ? `~${pct}% at reset` : `~${pct}% ${word} at reset`;
  }

  return (
    <View style={{ flexDirection: "row", height: RESET_STRIP_HEIGHT }}>
      <View
        style={{
          flex: 1,
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 8,
          minWidth: 0,
        }}
      >
        <Text
          numberOfLines={1}
          style={{
            color: aheadWarn ? theme.colors.statusWarning : theme.colors.foregroundMuted,
            ...TEXT["2xs"],
            fontWeight: aheadWarn ? WEIGHT.semibold : WEIGHT.medium,
            fontVariant: TABULAR,
            flexShrink: 1,
          }}
        >
          {paceSummary}
        </Text>
        {projectionLabel ? (
          <Text
            numberOfLines={1}
            style={{
              color: projectionWarn ? theme.colors.statusWarning : theme.colors.foregroundMuted,
              ...TEXT["2xs"],
              fontWeight: projectionWarn ? WEIGHT.semibold : WEIGHT.medium,
              fontVariant: TABULAR,
              flexShrink: 0,
            }}
          >
            {projectionLabel}
          </Text>
        ) : null}
      </View>
      <View style={{ width: Y_AXIS_WIDTH }} />
    </View>
  );
});

const CycleTooltip = memo(function CycleTooltip({
  theme,
  color,
  geometry,
  displayMode,
  slot,
  pointer,
  plotWidth,
}: {
  readonly theme: PluginTheme;
  readonly color: string;
  readonly geometry: CycleChartGeometry;
  readonly displayMode: LimitDisplayMode;
  readonly slot: CycleBarSlot;
  readonly pointer: Pointer;
  readonly plotWidth: number;
}) {
  const [size, setSize] = useState<{ width: number; height: number } | null>(null);
  const place = tooltipPlacement(
    pointer,
    size ?? { width: 0, height: 0 },
    { width: plotWidth, height: INLINE_PLOT_HEIGHT },
  );
  const muted = { color: theme.colors.foregroundMuted, ...TEXT.xs } as const;
  const shownPace = limitDisplayPercent(Math.round(slot.paceRemainingPct), displayMode);
  const shownActual =
    !slot.isFuture && slot.remainingPct !== null
      ? limitDisplayPercent(Math.round(slot.remainingPct), displayMode)
      : null;
  const shownProjected =
    slot.isFuture && slot.projectedRemainingPct !== null
      ? limitDisplayPercent(Math.round(slot.projectedRemainingPct), displayMode)
      : null;
  const delta =
    shownActual !== null
      ? shownActual - shownPace
      : shownProjected !== null
        ? shownProjected - shownPace
        : null;
  const dotColor = slot.isFuture
    ? geometry.projection?.kind === "runs_out"
      ? theme.colors.statusWarning
      : color
    : slot.aheadOfPace
      ? theme.colors.statusWarning
      : color;

  return (
    <View
      pointerEvents="none"
      onLayout={(event) => {
        const { width, height } = event.nativeEvent.layout;
        setSize((prev) => (prev && prev.width === width && prev.height === height ? prev : { width, height }));
      }}
      style={{
        position: "absolute",
        zIndex: 20,
        left: place.left,
        top: place.top,
        opacity: size ? 1 : 0,
        minWidth: Math.min(168, plotWidth),
        maxWidth: plotWidth,
        paddingHorizontal: 10,
        paddingVertical: 7,
        borderRadius: RADIUS.lg,
        borderWidth: 1,
        borderColor: withAlpha(theme.colors.border, 0.55),
        ...glassStyle(theme.colors.surface0, Platform.OS === "web"),
        shadowColor: "#000",
        shadowOpacity: 0.12,
        shadowRadius: 12,
        shadowOffset: { width: 0, height: 6 },
        gap: 3,
      }}
    >
      <Text style={[muted, { ...TEXT["2xs"] }]}>
        {formatCycleRange(slot.startMs, slot.endMs, geometry.bounds.durationMs)}
      </Text>
      {!slot.isFuture || shownProjected !== null ? (
        <View
          style={{
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 10,
          }}
        >
          <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
            <View
              style={{
                width: 8,
                height: 8,
                borderRadius: 4,
                backgroundColor: slot.isFuture || slot.estimated ? theme.colors.surface0 : dotColor,
                borderWidth: slot.isFuture || slot.estimated ? 1.5 : 0,
                borderColor: dotColor,
              }}
            />
            <Text style={muted}>
              {slot.isFuture
                ? displayMode === "used"
                  ? "Projected used"
                  : "Projected left"
                : displayMode === "used"
                  ? "Used"
                  : "Remaining"}
            </Text>
          </View>
          <Text
            style={{
              color: theme.colors.foreground,
              ...TEXT.xs,
              fontWeight: WEIGHT.semibold,
              fontVariant: TABULAR,
            }}
          >
            {slot.isFuture
              ? `~${shownProjected}%`
              : shownActual === null
                ? "—"
                : slot.estimated
                  ? `~${shownActual}%`
                  : `${shownActual}%`}
          </Text>
        </View>
      ) : null}
      <View
        style={{
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 10,
        }}
      >
        <Text style={muted}>Pace</Text>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
          <Text
            style={{
              color: theme.colors.foreground,
              ...TEXT.xs,
              fontWeight: WEIGHT.medium,
              fontVariant: TABULAR,
            }}
          >
            {`${shownPace}%`}
          </Text>
          {delta !== null && Math.abs(delta) > PACE_WARNING_DELTA_PCT ? (
            <Text
              style={{
                color: (slot.isFuture ? geometry.projection?.kind === "runs_out" : slot.aheadOfPace)
                  ? theme.colors.statusWarning
                  : theme.colors.foregroundMuted,
                ...TEXT["2xs"],
                fontWeight: WEIGHT.semibold,
                fontVariant: TABULAR,
              }}
            >
              {`${delta > 0 ? "+" : ""}${delta}%`}
            </Text>
          ) : null}
        </View>
      </View>
      {slot.hasReset && slot.resetReason ? (
        <Text
          style={{
            color: resetReasonVisual(slot.resetReason, theme).color,
            ...TEXT["2xs"],
            fontWeight: WEIGHT.medium,
          }}
        >
          {resetReasonVisual(slot.resetReason, theme).legendLabel}
        </Text>
      ) : null}
      {slot.isFuture ? (
        <Text style={[muted, { ...TEXT["2xs"] }]}>
          {shownProjected !== null ? "Projected at current pace" : "Upcoming in current cycle"}
        </Text>
      ) : slot.estimated ? (
        <Text style={[muted, { ...TEXT["2xs"] }]}>Estimated · no snapshots in period</Text>
      ) : null}
    </View>
  );
});

const CycleLineCanvas = memo(function CycleLineCanvas({
  svgMarkup,
  svgSide,
  color,
}: {
  readonly svgMarkup: string | null;
  readonly svgSide: number;
  readonly color: string;
}) {
  return (
    <View pointerEvents="none" style={{ flex: 1, overflow: "hidden" }}>
      {svgMarkup ? (
        <View
          style={{
            position: "absolute",
            left: 0,
            top: 0,
            width: svgSide,
            height: svgSide,
          }}
        >
          <SvgIconLeaf svg={svgMarkup} size={svgSide} color={color} />
        </View>
      ) : null}
    </View>
  );
});

const CycleBarTrack = memo(function CycleBarTrack({
  theme,
  geometry,
  displayMode,
  color,
  plotWidth,
  activeIndex,
}: {
  readonly theme: PluginTheme;
  readonly geometry: CycleChartGeometry;
  readonly displayMode: LimitDisplayMode;
  readonly color: string;
  readonly plotWidth: number;
  readonly activeIndex: number | null;
}) {
  const slotCount = geometry.slots.length;
  const forecastColor =
    geometry.projection?.kind === "runs_out" ? theme.colors.statusWarning : color;
  const slotWidth = Math.max(4, Math.ceil((plotWidth || 240) / Math.max(1, slotCount)));
  return (
    <View style={{ flex: 1, position: "relative" }}>
      <View
        pointerEvents="none"
        style={{
          flex: 1,
          flexDirection: "row",
          alignItems: "flex-end",
          gap: slotCount > 36 ? 1 : 2,
          paddingHorizontal: 1,
        }}
      >
        {geometry.slots.map((slot) => (
          <CycleBarColumn
            key={`cycle-bar-${slot.index}`}
            theme={theme}
            slot={slot}
            displayMode={displayMode}
            color={color}
            forecastColor={forecastColor}
            slotWidth={slotWidth}
            dimmed={activeIndex !== null && activeIndex !== slot.index}
            hovered={activeIndex === slot.index}
          />
        ))}
      </View>
      {plotWidth > 0 ? (
        <View
          pointerEvents="none"
          style={{
            position: "absolute",
            left: Math.round(geometry.nowX * 10) / 10 - 0.5,
            top: 0,
            bottom: 0,
            width: 1,
            backgroundColor: withAlpha(theme.colors.foreground, 0.35),
          }}
        />
      ) : null}
    </View>
  );
});

const CyclePlotInteractive = memo(function CyclePlotInteractive({
  theme,
  windowId,
  windowLabel,
  mode,
  displayMode,
  color,
  geometry,
  plotWidth,
  onPlotLayout,
  svgMarkup,
  svgSide,
}: {
  readonly theme: PluginTheme;
  readonly windowId: string;
  readonly windowLabel: string;
  readonly mode: "line" | "bar";
  readonly displayMode: LimitDisplayMode;
  readonly color: string;
  readonly geometry: CycleChartGeometry;
  readonly plotWidth: number;
  readonly onPlotLayout: (event: LayoutChangeEvent) => void;
  readonly svgMarkup: string | null;
  readonly svgSide: number;
}) {
  const slotCount = geometry.slots.length;
  const {
    plotRef,
    shown: pointer,
    clear: clearPointer,
    invalidateRect,
    handlers,
  } = useChartPointer(plotWidth, slotCount, "slots");

  useEffect(() => {
    clearPointer();
  }, [clearPointer, mode, displayMode, geometry.bounds.startMs, geometry.bounds.endMs]);

  const handleLayout = useCallback(
    (event: LayoutChangeEvent) => {
      invalidateRect();
      onPlotLayout(event);
    },
    [invalidateRect, onPlotLayout],
  );

  const activeIndex =
    pointer && slotCount > 0
      ? mode === "line"
        ? cycleSlotIndexAt(pointer.x, geometry)
        : Math.min(slotCount - 1, Math.max(0, pointer.index))
      : null;
  const activeSlot = activeIndex !== null ? geometry.slots[activeIndex] ?? null : null;

  return (
    <View
      ref={plotRef}
      testID={`window-history-plot-${windowId}`}
      onLayout={handleLayout}
      style={{ flex: 1, position: "relative", overflow: "visible" }}
    >
      <GridLines theme={theme} />

      {mode === "line" ? (
        <CycleLineCanvas svgMarkup={svgMarkup} svgSide={svgSide} color={color} />
      ) : (
        <CycleBarTrack
          theme={theme}
          geometry={geometry}
          displayMode={displayMode}
          color={color}
          plotWidth={plotWidth}
          activeIndex={activeIndex}
        />
      )}

      {mode === "line" && activeSlot && plotWidth > 0 ? (
        <View
          pointerEvents="none"
          testID={`cycle-hover-guide-${windowId}`}
          style={{
            position: "absolute",
            top: 0,
            bottom: 0,
            left: Math.round(activeSlot.x * 10) / 10 - 0.5,
            width: 1,
            backgroundColor: withAlpha(theme.colors.foregroundMuted, 0.45),
          }}
        />
      ) : null}

      <Pressable
        accessibilityRole="image"
        accessibilityLabel={`${windowLabel} current cycle pace chart`}
        style={[
          {
            position: "absolute",
            left: 0,
            right: 0,
            top: 0,
            bottom: 0,
          },
          Platform.OS === "web" ? { cursor: "auto" } : null,
        ]}
        {...handlers}
      />

      {pointer && activeSlot && plotWidth > 0 ? (
        <CycleTooltip
          theme={theme}
          color={color}
          geometry={geometry}
          displayMode={displayMode}
          slot={activeSlot}
          pointer={pointer}
          plotWidth={plotWidth}
        />
      ) : null}
    </View>
  );
});

const CycleXAxis = memo(function CycleXAxis({
  theme,
  startMs,
  endMs,
  durationMs,
  nowX,
  plotWidth,
}: {
  readonly theme: PluginTheme;
  readonly startMs: number;
  readonly endMs: number;
  readonly durationMs: number;
  readonly nowX: number;
  readonly plotWidth: number;
}) {
  const nowFrac = plotWidth > 0 ? nowX / plotWidth : 0;
  const showFloatingNowTick = plotWidth >= 140 && nowFrac > 0.22 && nowFrac < 0.78;
  return (
    <View style={{ flexDirection: "row", height: X_AXIS_HEIGHT }}>
      <View
        style={{
          flex: 1,
          position: "relative",
          flexDirection: "row",
          justifyContent: "space-between",
        }}
      >
        <Text style={{ color: theme.colors.foregroundMuted, ...TEXT["2xs"], fontVariant: TABULAR }}>
          {formatCycleTick(startMs, durationMs)}
        </Text>
        {showFloatingNowTick ? (
          <Text
            style={{
              position: "absolute",
              left: Math.max(0, nowX - 12),
              color: theme.colors.foreground,
              ...TEXT["2xs"],
              fontWeight: WEIGHT.medium,
            }}
          >
            Now
          </Text>
        ) : null}
        <Text style={{ color: theme.colors.foregroundMuted, ...TEXT["2xs"], fontVariant: TABULAR }}>
          {`↻ ${formatCycleTick(endMs, durationMs)}`}
        </Text>
      </View>
      <View style={{ width: Y_AXIS_WIDTH }} />
    </View>
  );
});

export interface CycleHistoryPlotProps {
  readonly theme: PluginTheme;
  readonly compact: boolean;
  readonly windowId: string;
  readonly windowLabel: string;
  readonly mode: "line" | "bar";
  readonly displayMode: LimitDisplayMode;
  readonly color: string;
  readonly geometry: CycleChartGeometry;
  readonly plotWidth: number;
  readonly onPlotLayout: (event: LayoutChangeEvent) => void;
}

export const CycleHistoryPlot = memo(function CycleHistoryPlot({
  theme,
  compact,
  windowId,
  windowLabel,
  mode,
  displayMode,
  color,
  geometry,
  plotWidth,
  onPlotLayout,
}: CycleHistoryPlotProps) {
  const svgMarkup = useMemo(() => {
    if (mode !== "line" || plotWidth <= 0) return null;
    return cycleChartSvg(geometry, {
      series: color,
      foreground: theme.colors.foreground,
      warning: theme.colors.statusWarning,
      surface: theme.colors.surface0,
      bonus: theme.colors.statusSuccess,
      credit: theme.colors.accent,
    });
  }, [
    mode,
    plotWidth,
    geometry,
    color,
    theme.colors.foreground,
    theme.colors.statusWarning,
    theme.colors.surface0,
    theme.colors.statusSuccess,
    theme.colors.accent,
  ]);

  const svgSide = Math.max(1, chartCanvasSide({ width: plotWidth, height: INLINE_PLOT_HEIGHT }));

  return (
    <View style={{ gap: CHART_GAP }}>
      <CycleStatusStrip
        theme={theme}
        compact={compact}
        geometry={geometry}
        displayMode={displayMode}
      />

      <View style={{ flexDirection: "row", alignItems: "stretch", height: INLINE_PLOT_HEIGHT }}>
        <CyclePlotInteractive
          theme={theme}
          windowId={windowId}
          windowLabel={windowLabel}
          mode={mode}
          displayMode={displayMode}
          color={color}
          geometry={geometry}
          plotWidth={plotWidth}
          onPlotLayout={onPlotLayout}
          svgMarkup={svgMarkup}
          svgSide={svgSide}
        />
        <RightYAxis theme={theme} />
      </View>

      <CycleXAxis
        theme={theme}
        startMs={geometry.bounds.startMs}
        endMs={geometry.bounds.endMs}
        durationMs={geometry.bounds.durationMs}
        nowX={geometry.nowX}
        plotWidth={plotWidth}
      />
    </View>
  );
});
