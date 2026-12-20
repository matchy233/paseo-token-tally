import type { PluginTheme } from "@getpaseo/plugin";
import { Icon } from "@getpaseo/plugin/client/ui";
import { useEffect, useMemo, useState } from "react";
import { ActivityIndicator, Platform, Pressable, Text, View } from "react-native";
import type { QuotaBarPoint, QuotaWindowSeries } from "../shared/contracts/quota.js";
import { chartCanvasSide, tooltipPlacement } from "./chart.js";
import { cycleChartGeometry, multiCyclePaceOverlay } from "./cycleChart.js";
import {
  CHART_BODY_HEIGHT,
  CHART_GAP,
  CycleHistoryPlot,
  EstimatedBarFill,
  formatShortTime,
  GridLines,
  INLINE_PLOT_HEIGHT,
  RESET_STRIP_HEIGHT,
  RightYAxis,
  X_AXIS_HEIGHT,
  Y_AXIS_WIDTH,
} from "./CycleHistoryPlot.js";
import { glassStyle, withAlpha } from "./glass.js";
import {
  limitDisplayPercent,
  memberCycleBounds,
  type LimitDisplayMode,
  type LimitPool,
  type LimitPoolWindow,
} from "./limits.js";
import { drawsSvgImages } from "./platform.js";
import { knownProvider, providerColors } from "./providers.js";
import {
  ensureChartContrast,
  quotaChartGeometry,
  quotaChartSvg,
  resetLabelPlacements,
  resetMarkerIndices,
  type QuotaChartGeometry,
  type QuotaSlot,
} from "./quotaChart.js";
import { formatShortDate, formatShortDateTime } from "./quotaSnapshots.js";
import { useMaskEmails } from "./RedactedText.js";
import { RADIUS, TABULAR, TEXT, WEIGHT } from "./scale.js";
import { Segmented, textStyles, useMeasuredWidth } from "./ui.js";
import { type Pointer, useChartPointer } from "./UsageChart.js";
import {
  accountChipLabel,
  matchWindowHistory,
  windowHistoryRangeOptions,
  type MatchedAccountHistory,
  type QuotaHistoryDays,
  type WindowHistoryRange,
} from "./windowHistory.js";

export interface WindowHistoryChartProps {
  readonly theme: PluginTheme;
  readonly compact?: boolean;
  readonly pool: LimitPool;
  readonly window: LimitPoolWindow;
  readonly now: number;
  readonly mode: "line" | "bar";
  readonly displayMode?: LimitDisplayMode;
  readonly range: WindowHistoryRange;
  readonly hasActiveCycle?: boolean;
  readonly onRangeChange: (range: WindowHistoryRange) => void;
  readonly series: readonly QuotaWindowSeries[];
  readonly loading: boolean;
  readonly error?: unknown;
}

interface ActiveAccountLayer {
  readonly matched: MatchedAccountHistory;
  readonly series: QuotaWindowSeries;
  readonly color: string;
  readonly geometry: QuotaChartGeometry;
}

function formatAxisTick(timestampMs: number, days: QuotaHistoryDays): string {
  return days <= 1 ? formatShortTime(timestampMs) : formatShortDate(timestampMs);
}

function slotRemainingPct(bar: QuotaBarPoint | undefined, slot: QuotaSlot | undefined): number | null {
  if (slot && slot.kind !== "empty") return Math.round(slot.remainingPct);
  if (bar && typeof bar.remainingPct === "number" && Number.isFinite(bar.remainingPct)) {
    return Math.round(Math.max(0, Math.min(100, bar.remainingPct)));
  }
  return null;
}

function ProfileChips({
  theme,
  accounts,
  color,
  selected,
  onSelect,
}: {
  readonly theme: PluginTheme;
  readonly accounts: readonly MatchedAccountHistory[];
  readonly color: string;
  readonly selected: number;
  readonly onSelect: (next: number) => void;
}) {
  const maskEmails = useMaskEmails();
  const allAccounts = useMemo(() => accounts.map((entry) => entry.account), [accounts]);
  return (
    <View
      accessibilityRole="tablist"
      aria-label="Account history filter"
      style={{
        flexDirection: "row",
        flexWrap: "wrap",
        alignItems: "center",
        padding: 2,
        borderRadius: RADIUS.md,
        backgroundColor: theme.colors.surface2,
        gap: 2,
        flexShrink: 1,
        minWidth: 0,
      }}
    >
      {accounts.map((entry) => {
        const active = selected === entry.profileNumber;
        const hasData = entry.series !== null && entry.series.bars.length > 0;
        const label = accountChipLabel(entry, allAccounts, maskEmails);
        return (
          <Pressable
            key={entry.account.key}
            accessibilityRole="tab"
            accessibilityLabel={label}
            aria-selected={active}
            accessibilityState={{ selected: active }}
            onPress={() => onSelect(entry.profileNumber)}
            style={[
              {
                flexDirection: "row",
                alignItems: "center",
                gap: 5,
                paddingHorizontal: 8,
                paddingVertical: 3,
                minHeight: 22,
                maxWidth: 160,
                borderRadius: RADIUS.sm,
                borderWidth: 1,
                borderColor: active ? theme.colors.border : "transparent",
                backgroundColor: active ? theme.colors.surface0 : "transparent",
              },
              Platform.OS === "web" ? { cursor: "pointer" } : null,
              !hasData && !active ? { opacity: 0.5 } : null,
            ]}
          >
            <View
              style={{
                width: 6,
                height: 6,
                borderRadius: 3,
                backgroundColor: color,
                opacity: active ? 1 : 0.45,
                flexShrink: 0,
              }}
            />
            <Text
              numberOfLines={1}
              ellipsizeMode="tail"
              style={{
                color: active ? theme.colors.foreground : theme.colors.foregroundMuted,
                ...TEXT["2xs"],
                fontWeight: active ? WEIGHT.semibold : WEIGHT.medium,
                fontVariant: TABULAR,
                flexShrink: 1,
              }}
            >
              {label}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}

function ResetLines({
  theme,
  resetIndices,
  count,
  mode,
  xs,
  plotWidth,
}: {
  readonly theme: PluginTheme;
  readonly resetIndices: readonly number[];
  readonly count: number;
  readonly mode: "line" | "bar";
  readonly xs: readonly number[];
  readonly plotWidth: number;
}) {
  return (
    <>
      {resetIndices.map((idx) => {
        const px = mode === "line" && plotWidth > 0 ? xs[idx] : undefined;
        const fraction =
          mode === "line"
            ? count <= 1
              ? 0.5
              : idx / (count - 1)
            : count <= 0
              ? 0
              : idx / count;
        return (
          <View
            key={`reset-${idx}`}
            pointerEvents="none"
            style={{
              position: "absolute",
              left: px !== undefined ? px : `${Math.min(100, Math.max(0, fraction * 100))}%`,
              top: -4,
              bottom: 0,
              width: 0,
              borderLeftWidth: 1,
              borderStyle: "dashed",
              borderColor: theme.colors.foregroundMuted,
            }}
          />
        );
      })}
    </>
  );
}

function InlineTooltip({
  theme,
  layer,
  displayMode,
  index,
  bar,
  resetSummary,
  pointer,
  plotWidth,
}: {
  readonly theme: PluginTheme;
  readonly layer: ActiveAccountLayer;
  readonly displayMode: LimitDisplayMode;
  readonly index: number;
  readonly bar: QuotaBarPoint;
  readonly resetSummary?: string;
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
  const slot = layer.geometry.slots[index];
  const rawRemaining = slotRemainingPct(bar, slot);
  const pct = rawRemaining === null ? null : limitDisplayPercent(rawRemaining, displayMode);
  const estimated = slot?.kind === "estimated";
  const resetHere = bar.hasReset;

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
        minWidth: 164,
        maxWidth: Math.max(176, plotWidth),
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
        {`${formatShortDateTime(bar.bucketStartMs)} – ${formatShortDateTime(bar.bucketEndMs)}`}
      </Text>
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
              backgroundColor: estimated ? theme.colors.surface0 : layer.color,
              borderWidth: estimated ? 1.5 : 0,
              borderColor: layer.color,
            }}
          />
          <Text style={muted}>{displayMode === "used" ? "Used" : "Remaining"}</Text>
        </View>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 5 }}>
          {resetHere ? (
            <Text style={{ color: theme.colors.foregroundMuted, ...TEXT["2xs"] }}>
              {resetSummary ? `Reset · ${resetSummary}` : "Reset"}
            </Text>
          ) : null}
          <Text
            style={{
              color: theme.colors.foreground,
              ...TEXT.xs,
              fontWeight: WEIGHT.semibold,
              fontVariant: TABULAR,
            }}
          >
            {pct === null ? "—" : estimated ? `~${pct}%` : `${pct}%`}
          </Text>
        </View>
      </View>
      {estimated ? (
        <Text style={[muted, { ...TEXT["2xs"] }]}>Estimated · no snapshots in period</Text>
      ) : null}
    </View>
  );
}

export function WindowHistoryChart({
  theme,
  compact = false,
  pool,
  window: limitWindow,
  now,
  mode,
  displayMode = "remaining",
  range,
  hasActiveCycle = false,
  onRangeChange,
  series,
  loading,
  error,
}: WindowHistoryChartProps) {
  const provider = knownProvider(pool.driver);
  const rangeOptions = useMemo(
    () => windowHistoryRangeOptions(limitWindow, hasActiveCycle),
    [limitWindow, hasActiveCycle],
  );
  const matched = useMemo(
    () => matchWindowHistory(pool, limitWindow, series),
    [pool, limitWindow, series],
  );
  const seriesColor = useMemo(() => {
    const raw = provider ? providerColors(theme)[provider] : theme.colors.foreground;
    return ensureChartContrast(raw, theme.colors.surface0, theme.colors.foreground);
  }, [provider, theme]);
  const isMultiAccount = matched.length > 1;
  const effectiveMode: "line" | "bar" = !drawsSvgImages || mode === "bar" ? "bar" : "line";
  const isCycleRange = range === "cycle";
  const historyDays: QuotaHistoryDays = range === "cycle" ? 1 : range;

  const [selectedProfile, setSelectedProfile] = useState<number | null>(null);
  const [plotWidth, onPlotLayout] = useMeasuredWidth(`window-history:${pool.driver}:${limitWindow.id}`);

  const memberByAccountKey = useMemo(() => {
    const map = new Map(limitWindow.members.map((m) => [m.account.key, m]));
    return map;
  }, [limitWindow.members]);

  const defaultProfile = useMemo(() => {
    const hasData = (entry: MatchedAccountHistory) =>
      entry.series !== null && entry.series.bars.length > 0;
    const hasCycle = (entry: MatchedAccountHistory) => {
      const m = memberByAccountKey.get(entry.account.key);
      return m ? memberCycleBounds(m.window, now) !== null : false;
    };
    if (isCycleRange) {
      return (
        matched.find((entry) => hasData(entry) && hasCycle(entry))?.profileNumber ??
        matched.find(hasCycle)?.profileNumber ??
        matched.find(hasData)?.profileNumber ??
        matched[0]?.profileNumber ??
        1
      );
    }
    return matched.find(hasData)?.profileNumber ?? matched[0]?.profileNumber ?? 1;
  }, [matched, memberByAccountKey, now, isCycleRange]);

  const resolvedSelection: number =
    selectedProfile !== null && matched.some((entry) => entry.profileNumber === selectedProfile)
      ? selectedProfile
      : defaultProfile;

  const selectedEntry = useMemo(
    () => matched.find((item) => item.profileNumber === resolvedSelection) ?? null,
    [matched, resolvedSelection],
  );
  const selectedMember = selectedEntry ? memberByAccountKey.get(selectedEntry.account.key) ?? null : null;

  const cycleGeometry = useMemo(() => {
    if (!isCycleRange || !selectedMember) return null;
    return cycleChartGeometry({
      bars: selectedEntry?.series?.bars ?? [],
      resets: selectedEntry?.series?.resets ?? [],
      member: selectedMember,
      nowMs: now,
      width: plotWidth,
      height: INLINE_PLOT_HEIGHT,
      displayMode,
    });
  }, [isCycleRange, selectedMember, selectedEntry, now, plotWidth, displayMode]);

  const activeLayer = useMemo<ActiveAccountLayer | null>(() => {
    if (isCycleRange) return null;
    if (!selectedEntry?.series || selectedEntry.series.bars.length === 0) return null;
    return {
      matched: selectedEntry,
      series: selectedEntry.series,
      color: seriesColor,
      geometry: quotaChartGeometry(
        selectedEntry.series.bars,
        selectedEntry.series.resets,
        plotWidth,
        INLINE_PLOT_HEIGHT,
        selectedEntry.series.nextResetAtMs,
        displayMode,
      ),
    };
  }, [isCycleRange, selectedEntry, seriesColor, plotWidth, displayMode]);

  const referenceBars = activeLayer?.series.bars ?? [];
  const barCount = referenceBars.length;

  const resetIndices = useMemo(() => {
    if (!activeLayer) return [];
    return resetMarkerIndices(activeLayer.series.bars, activeLayer.series.resets);
  }, [activeLayer]);

  const resetLabels = useMemo(
    () =>
      resetLabelPlacements({
        resetIndices,
        count: barCount,
        mode: effectiveMode,
        xs: activeLayer?.geometry.xs ?? [],
        plotWidth,
        compact,
      }),
    [resetIndices, barCount, effectiveMode, activeLayer, plotWidth, compact],
  );

  const multiPace = useMemo(() => {
    if (!activeLayer) return { pacePaths: [], resetSummaries: new Map<number, string>() };
    const fallbackMins =
      selectedMember?.window.windowDurationMins ??
      limitWindow.members[0]?.window.windowDurationMins;
    const fallbackDuration = typeof fallbackMins === "number" ? fallbackMins * 60 : null;
    return multiCyclePaceOverlay({
      bars: activeLayer.series.bars,
      resets: activeLayer.series.resets,
      durationSeconds: activeLayer.series.durationSeconds ?? fallbackDuration,
      nextResetAtMs: activeLayer.series.nextResetAtMs,
      width: plotWidth,
      height: INLINE_PLOT_HEIGHT,
      displayMode,
    });
  }, [activeLayer, selectedMember, limitWindow.members, plotWidth, displayMode]);

  const svgMarkup = useMemo(() => {
    if (effectiveMode !== "line" || plotWidth <= 0 || !activeLayer) return null;
    return quotaChartSvg(activeLayer.geometry, activeLayer.color, {
      paths: multiPace.pacePaths,
      color: theme.colors.foreground,
    });
  }, [effectiveMode, plotWidth, activeLayer, multiPace.pacePaths, theme.colors.foreground]);

  const svgSide = Math.max(1, chartCanvasSide({ width: plotWidth, height: INLINE_PLOT_HEIGHT }));

  const {
    plotRef,
    shown: pointer,
    clear: clearPointer,
    handlers,
  } = useChartPointer(
    plotWidth,
    barCount,
    effectiveMode === "line" ? "points" : "slots",
  );
  useEffect(() => {
    clearPointer();
  }, [clearPointer, range, effectiveMode, resolvedSelection]);
  const activeIndex = pointer && barCount > 0 ? Math.min(barCount - 1, Math.max(0, pointer.index)) : null;
  const referenceHoveredBar = activeIndex !== null ? referenceBars[activeIndex] ?? null : null;

  const text = textStyles(theme);
  const firstBar = referenceBars[0];
  const midBar = barCount > 2 ? referenceBars[Math.floor(barCount / 2)] : undefined;

  const rangeSegments = useMemo(
    () => rangeOptions.map((opt) => ({ value: String(opt.value), label: opt.label })),
    [rangeOptions],
  );

  const historyThroughText = useMemo(() => {
    if (isCycleRange) {
      const ms = selectedEntry?.series?.historyThroughMs;
      return typeof ms === "number" && Number.isFinite(ms)
        ? `Through ${formatShortDateTime(ms)}`
        : "Current cycle";
    }
    const ms = activeLayer?.series.historyThroughMs;
    if (typeof ms !== "number" || !Number.isFinite(ms)) return null;
    return `Through ${formatShortDateTime(ms)}`;
  }, [isCycleRange, selectedEntry, activeLayer]);

  return (
    <View style={{ gap: 8, minWidth: 0 }}>
      {/* Compact inline toolbar: account profile chips (left) + range selector (right) */}
      <View
        style={{
          flexDirection: "row",
          flexWrap: "wrap",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 8,
          minHeight: 26,
        }}
      >
        {isMultiAccount ? (
          <ProfileChips
            theme={theme}
            accounts={matched}
            color={seriesColor}
            selected={resolvedSelection}
            onSelect={setSelectedProfile}
          />
        ) : (
          <Text numberOfLines={1} style={[text.label, { ...TEXT["2xs"], fontVariant: TABULAR }]}>
            {historyThroughText ?? ""}
          </Text>
        )}
        <Segmented
          theme={theme}
          label={`${limitWindow.label} history range`}
          options={rangeSegments}
          value={String(range)}
          onChange={(next) => {
            if (next === "cycle") {
              onRangeChange("cycle");
              return;
            }
            const parsed = Number(next);
            if (parsed === 1 || parsed === 7 || parsed === 30) onRangeChange(parsed);
          }}
        />
      </View>

      {/* Fixed-height plot area across cycle / loading / error / empty / ready states */}
      {isCycleRange ? (
        cycleGeometry ? (
          <CycleHistoryPlot
            theme={theme}
            compact={compact}
            windowId={limitWindow.id}
            windowLabel={limitWindow.label}
            mode={effectiveMode}
            displayMode={displayMode}
            color={seriesColor}
            geometry={cycleGeometry}
            plotWidth={plotWidth}
            onPlotLayout={onPlotLayout}
          />
        ) : (
          <View
            style={{
              height: CHART_BODY_HEIGHT,
              alignItems: "center",
              justifyContent: "center",
              paddingHorizontal: 12,
              gap: 2,
            }}
          >
            <Text style={[text.body, { fontWeight: WEIGHT.medium, textAlign: "center" }]}>
              No active cycle for this account
            </Text>
            <Text style={[text.label, { textAlign: "center" }]}>
              Select another range to view recorded history.
            </Text>
          </View>
        )
      ) : loading && !activeLayer ? (
        <View
          style={{
            height: CHART_BODY_HEIGHT,
            alignItems: "center",
            justifyContent: "center",
            gap: 6,
          }}
        >
          <ActivityIndicator size="small" color={theme.colors.foregroundMuted} />
          <Text style={[text.label, { ...TEXT.xs }]}>Loading history…</Text>
        </View>
      ) : error && !activeLayer ? (
        <View
          style={{
            height: CHART_BODY_HEIGHT,
            alignItems: "center",
            justifyContent: "center",
            paddingHorizontal: 12,
          }}
        >
          <Text style={[text.label, { textAlign: "center" }]}>
            Unable to load quota history for this window.
          </Text>
        </View>
      ) : !activeLayer ? (
        <View
          style={{
            height: CHART_BODY_HEIGHT,
            alignItems: "center",
            justifyContent: "center",
            paddingHorizontal: 12,
            gap: 2,
          }}
        >
          <Text style={[text.body, { fontWeight: WEIGHT.medium, textAlign: "center" }]}>
            No history recorded yet
          </Text>
          <Text style={[text.label, { textAlign: "center" }]}>
            Snapshots build up automatically as you view Limits or finish turns.
          </Text>
        </View>
      ) : (
        <View style={{ gap: CHART_GAP }}>
          {/* Reset label strip (single-account view only so multi-account stays uncluttered) */}
          <View style={{ flexDirection: "row", height: RESET_STRIP_HEIGHT }}>
            <View style={{ flex: 1, position: "relative" }}>
              {resetLabels.map((item, i) => {
                const summary = multiPace.resetSummaries.get(item.index);
                const nextItem = resetLabels[i + 1];
                const roomPx =
                  !compact && item.leftPx !== undefined
                    ? nextItem?.leftPx !== undefined
                      ? nextItem.leftPx - item.leftPx
                      : plotWidth - item.leftPx
                    : 0;
                const labelText = summary && roomPx >= 115 ? `Reset · ${summary}` : "Reset";
                return (
                  <Text
                    key={`reset-lbl-${item.index}`}
                    numberOfLines={1}
                    style={{
                      position: "absolute",
                      left: item.leftPx !== undefined ? item.leftPx : `${item.leftPct}%`,
                      top: 0,
                      color: theme.colors.foregroundMuted,
                      ...TEXT["2xs"],
                    }}
                  >
                    {labelText}
                  </Text>
                );
              })}
            </View>
            <View style={{ width: Y_AXIS_WIDTH }} />
          </View>

          {/* Main plot + right Y-axis */}
          <View style={{ flexDirection: "row", alignItems: "stretch", height: INLINE_PLOT_HEIGHT }}>
            <View
              ref={plotRef}
              testID={`window-history-plot-${limitWindow.id}`}
              onLayout={onPlotLayout}
              style={{ flex: 1, position: "relative", overflow: "visible" }}
            >
              <GridLines theme={theme} />
              <ResetLines
                theme={theme}
                resetIndices={resetIndices}
                count={barCount}
                mode={effectiveMode}
                xs={activeLayer.geometry.xs}
                plotWidth={plotWidth}
              />

              {effectiveMode === "line" ? (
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
                      <Icon
                        icon={{ svg: svgMarkup }}
                        size={svgSide}
                        color={activeLayer.color}
                      />
                    </View>
                  ) : null}
                </View>
              ) : (
                <View
                  pointerEvents="none"
                  style={{
                    flex: 1,
                    flexDirection: "row",
                    alignItems: "flex-end",
                    gap: barCount > 45 ? 1 : 2,
                    paddingHorizontal: 1,
                  }}
                >
                  {activeLayer.geometry.slots.map((slot, idx) => {
                    const hovered = activeIndex === idx;
                    if (slot.kind === "empty") {
                      return <View key={`bar-${idx}`} style={{ flex: 1, height: "100%" }} />;
                    }
                    const shownPct = limitDisplayPercent(slot.remainingPct, displayMode);
                    const heightPx = Math.max(4, Math.round((shownPct / 100) * INLINE_PLOT_HEIGHT));
                    return (
                      <View
                        key={`bar-${idx}`}
                        style={{
                          flex: 1,
                          height: "100%",
                          justifyContent: "flex-end",
                          opacity: activeIndex !== null && !hovered ? 0.55 : 1,
                        }}
                      >
                        {slot.kind === "estimated" ? (
                          <EstimatedBarFill color={activeLayer.color} height={heightPx} />
                        ) : (
                          <View
                            style={{
                              width: "100%",
                              height: heightPx,
                              borderTopLeftRadius: 3,
                              borderTopRightRadius: 3,
                              backgroundColor: activeLayer.color,
                              opacity: hovered ? 1 : 0.85,
                            }}
                          />
                        )}
                      </View>
                    );
                  })}
                </View>
              )}

              {/* Hover crosshair + active dot in Line mode */}
              {effectiveMode === "line" && activeIndex !== null && plotWidth > 0 ? (
                <>
                  <View
                    pointerEvents="none"
                    style={{
                      position: "absolute",
                      top: 0,
                      bottom: 0,
                      left: activeLayer.geometry.xs[activeIndex] ?? 0,
                      width: 1,
                      backgroundColor: withAlpha(theme.colors.foregroundMuted, 0.45),
                    }}
                  />
                  {(() => {
                    const slot = activeLayer.geometry.slots[activeIndex];
                    if (!slot || slot.kind === "empty") return null;
                    const estimated = slot.kind === "estimated";
                    return (
                      <View
                        pointerEvents="none"
                        style={{
                          position: "absolute",
                          left: slot.x - 4,
                          top: slot.y - 4,
                          width: 8,
                          height: 8,
                          borderRadius: 4,
                          backgroundColor: estimated ? theme.colors.surface0 : activeLayer.color,
                          borderWidth: 2,
                          borderColor: estimated ? activeLayer.color : theme.colors.surface0,
                        }}
                      />
                    );
                  })()}
                </>
              ) : null}

              {/* Full-area interactive pointer target */}
              <Pressable
                accessibilityRole="image"
                accessibilityLabel={`${limitWindow.label} quota history chart`}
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

              {/* Floating tooltip */}
              {pointer && activeIndex !== null && referenceHoveredBar && plotWidth > 0 ? (
                <InlineTooltip
                  theme={theme}
                  layer={activeLayer}
                  displayMode={displayMode}
                  index={activeIndex}
                  bar={referenceHoveredBar}
                  resetSummary={multiPace.resetSummaries.get(activeIndex)}
                  pointer={pointer}
                  plotWidth={plotWidth}
                />
              ) : null}
            </View>

            <RightYAxis theme={theme} />
          </View>

          {/* X-axis */}
          <View style={{ flexDirection: "row", height: X_AXIS_HEIGHT }}>
            <View style={{ flex: 1, flexDirection: "row", justifyContent: "space-between" }}>
              <Text style={{ color: theme.colors.foregroundMuted, ...TEXT["2xs"], fontVariant: TABULAR }}>
                {firstBar ? formatAxisTick(firstBar.bucketStartMs, historyDays) : ""}
              </Text>
              <Text style={{ color: theme.colors.foregroundMuted, ...TEXT["2xs"], fontVariant: TABULAR }}>
                {midBar ? formatAxisTick(midBar.bucketStartMs, historyDays) : ""}
              </Text>
              <Text style={{ color: theme.colors.foregroundMuted, ...TEXT["2xs"], fontVariant: TABULAR }}>
                Now
              </Text>
            </View>
            <View style={{ width: Y_AXIS_WIDTH }} />
          </View>
        </View>
      )}
    </View>
  );
}
