import type { PluginTheme } from "@getpaseo/plugin";
import { Icon } from "@getpaseo/plugin/client/ui";
import { useEffect, useMemo, useState } from "react";
import { type LayoutChangeEvent, Platform, Pressable, Text, View } from "react-native";
import { chartCanvasSide, tooltipPlacement } from "./chart.js";
import {
  cycleChartSvg,
  type CycleBarSlot,
  type CycleChartGeometry,
} from "./cycleChart.js";
import { glassStyle, withAlpha } from "./glass.js";
import { hatchCanvasSide, hatchSvg } from "./limitBar.js";
import { limitDisplayPercent, type LimitDisplayMode } from "./limits.js";
import { formatShortDate, formatShortDateTime } from "./quotaSnapshots.js";
import { RADIUS, TABULAR, TEXT, WEIGHT } from "./scale.js";
import { useMeasuredWidth } from "./ui.js";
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

export function GridLines({ theme }: { readonly theme: PluginTheme }) {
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
}

export function RightYAxis({ theme }: { readonly theme: PluginTheme }) {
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
}

export function EstimatedBarFill({
  color,
  height,
  backdropColor,
}: {
  readonly color: string;
  readonly height: number;
  readonly backdropColor?: string;
}) {
  const [width, onLayout] = useMeasuredWidth("window-history-est-bar");
  const safeHeight = Math.max(4, height);
  const side = width > 0 ? hatchCanvasSide(width, safeHeight) : 0;
  return (
    <View
      onLayout={onLayout}
      style={{
        width: "100%",
        height: safeHeight,
        borderTopLeftRadius: 3,
        borderTopRightRadius: 3,
        borderWidth: backdropColor ? 1 : 0,
        borderBottomWidth: 0,
        borderTopWidth: backdropColor ? 1.25 : 1.5,
        borderStyle: "dashed",
        borderColor: withAlpha(color, backdropColor ? 0.62 : 0.7),
        backgroundColor: backdropColor ?? withAlpha(color, 0.08),
        overflow: "hidden",
      }}
    >
      {backdropColor ? (
        <View
          pointerEvents="none"
          style={{
            position: "absolute",
            left: 0,
            right: 0,
            top: 0,
            bottom: 0,
            backgroundColor: withAlpha(color, 0.04),
          }}
        />
      ) : null}
      {side > 0 ? (
        <View
          pointerEvents="none"
          style={{
            position: "absolute",
            left: 0,
            top: 0,
            width: side,
            height: side,
            opacity: backdropColor ? 0.34 : 0.25,
          }}
        >
          <Icon
            icon={{ svg: hatchSvg(side, safeHeight, color) }}
            size={side}
            color={color}
          />
        </View>
      ) : null}
    </View>
  );
}

function FutureForecastBar({
  color,
  backdropColor,
  shownPct,
  hovered,
}: {
  readonly color: string;
  readonly backdropColor: string;
  readonly shownPct: number;
  readonly hovered: boolean;
}) {
  if (shownPct <= 0) {
    return (
      <View
        style={{
          width: "72%",
          height: 3,
          borderRadius: 1.5,
          backgroundColor: withAlpha(color, hovered ? 0.65 : 0.42),
        }}
      />
    );
  }
  const heightPx = Math.max(4, Math.round((shownPct / 100) * INLINE_PLOT_HEIGHT));
  return (
    <View
      style={{
        width: "72%",
        height: heightPx,
        borderTopLeftRadius: 3,
        borderTopRightRadius: 3,
        borderWidth: 1.25,
        borderBottomWidth: 0,
        borderStyle: "dashed",
        borderColor: withAlpha(color, hovered ? 0.85 : 0.6),
        backgroundColor: backdropColor,
        overflow: "hidden",
      }}
    >
      <View
        pointerEvents="none"
        style={{
          flex: 1,
          backgroundColor: withAlpha(color, hovered ? 0.12 : 0.04),
        }}
      />
    </View>
  );
}

function CycleBarColumn({
  theme,
  slot,
  displayMode,
  color,
  forecastColor,
  dimmed,
  hovered,
}: {
  readonly theme: PluginTheme;
  readonly slot: CycleBarSlot;
  readonly displayMode: LimitDisplayMode;
  readonly color: string;
  readonly forecastColor: string;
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

  return (
    <View
      style={{
        flex: 1,
        height: "100%",
        position: "relative",
        alignItems: "center",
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
            borderTopColor: withAlpha(theme.colors.foregroundMuted, slot.isFuture ? 0.3 : 0.48),
            backgroundColor: withAlpha(theme.colors.foreground, slot.isFuture ? 0.065 : 0.1),
          }}
        />
      ) : null}
      {shownPct !== null ? (
        <View style={{ width: "72%", zIndex: 1 }}>
          {slot.estimated ? (
            <EstimatedBarFill
              color={barColor}
              height={actualHeightPx}
              backdropColor={theme.colors.surface0}
            />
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
        <View style={{ width: "100%", alignItems: "center", zIndex: 1 }}>
          <FutureForecastBar
            color={forecastColor}
            backdropColor={theme.colors.surface0}
            shownPct={projectedShown}
            hovered={hovered}
          />
        </View>
      ) : null}
    </View>
  );
}

function CycleStatusStrip({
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
}

function CycleTooltip({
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
      onLayout={(event) =>
        setSize({ width: event.nativeEvent.layout.width, height: event.nativeEvent.layout.height })
      }
      style={{
        position: "absolute",
        zIndex: 20,
        left: place.left,
        top: place.top,
        opacity: size ? 1 : 0,
        minWidth: 168,
        maxWidth: Math.max(180, plotWidth),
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
      {slot.isFuture ? (
        <Text style={[muted, { ...TEXT["2xs"] }]}>
          {shownProjected !== null ? "Projected at current pace" : "Upcoming in current cycle"}
        </Text>
      ) : slot.estimated ? (
        <Text style={[muted, { ...TEXT["2xs"] }]}>Estimated · no snapshots in period</Text>
      ) : null}
    </View>
  );
}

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

export function CycleHistoryPlot({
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
  const slotCount = geometry.slots.length;
  const {
    plotRef,
    shown: pointer,
    clear: clearPointer,
    handlers,
  } = useChartPointer(plotWidth, slotCount, "slots");

  useEffect(() => {
    clearPointer();
  }, [clearPointer, mode, displayMode, geometry.bounds.startMs, geometry.bounds.endMs]);

  const activeIndex =
    pointer && slotCount > 0 ? Math.min(slotCount - 1, Math.max(0, pointer.index)) : null;
  const activeSlot = activeIndex !== null ? geometry.slots[activeIndex] ?? null : null;

  const svgMarkup = useMemo(() => {
    if (mode !== "line" || plotWidth <= 0) return null;
    return cycleChartSvg(geometry, {
      series: color,
      foreground: theme.colors.foreground,
      warning: theme.colors.statusWarning,
      surface: theme.colors.surface0,
    });
  }, [mode, plotWidth, geometry, color, theme]);

  const svgSide = Math.max(1, chartCanvasSide({ width: plotWidth, height: INLINE_PLOT_HEIGHT }));
  const nowFrac = plotWidth > 0 ? geometry.nowX / plotWidth : 0;
  const showFloatingNowTick = plotWidth >= 140 && nowFrac > 0.22 && nowFrac < 0.78;

  return (
    <View style={{ gap: CHART_GAP }}>
      <CycleStatusStrip
        theme={theme}
        compact={compact}
        geometry={geometry}
        displayMode={displayMode}
      />

      <View style={{ flexDirection: "row", alignItems: "stretch", height: INLINE_PLOT_HEIGHT }}>
        <View
          ref={plotRef}
          testID={`window-history-plot-${windowId}`}
          onLayout={onPlotLayout}
          style={{ flex: 1, position: "relative", overflow: "visible" }}
        >
          <GridLines theme={theme} />

          {mode === "line" ? (
            <View pointerEvents="none" style={{ flex: 1, overflow: "hidden" }}>
              {svgMarkup && plotWidth > 0 ? (
                <View
                  style={{
                    position: "absolute",
                    left: 0,
                    top: 0,
                    width: svgSide,
                    height: svgSide,
                  }}
                >
                  <Icon icon={{ svg: svgMarkup }} size={svgSide} color={color} />
                </View>
              ) : null}
            </View>
          ) : (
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
                    forecastColor={
                      geometry.projection?.kind === "runs_out" ? theme.colors.statusWarning : color
                    }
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
                    left: geometry.nowX,
                    top: 0,
                    bottom: 0,
                    width: 1,
                    backgroundColor: withAlpha(theme.colors.foreground, 0.35),
                  }}
                />
              ) : null}
            </View>
          )}

          {mode === "line" && activeSlot && plotWidth > 0 ? (
            <View
              pointerEvents="none"
              style={{
                position: "absolute",
                top: 0,
                bottom: 0,
                left: activeSlot.x,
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

        <RightYAxis theme={theme} />
      </View>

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
            {formatCycleTick(geometry.bounds.startMs, geometry.bounds.durationMs)}
          </Text>
          {showFloatingNowTick ? (
            <Text
              style={{
                position: "absolute",
                left: Math.max(0, geometry.nowX - 12),
                color: theme.colors.foreground,
                ...TEXT["2xs"],
                fontWeight: WEIGHT.medium,
              }}
            >
              Now
            </Text>
          ) : null}
          <Text style={{ color: theme.colors.foregroundMuted, ...TEXT["2xs"], fontVariant: TABULAR }}>
            {`↻ ${formatCycleTick(geometry.bounds.endMs, geometry.bounds.durationMs)}`}
          </Text>
        </View>
        <View style={{ width: Y_AXIS_WIDTH }} />
      </View>
    </View>
  );
}
