import type { PluginTheme } from "@getpaseo/plugin";
import { memo, useEffect, useMemo, useState } from "react";
import { ActivityIndicator, type LayoutChangeEvent, Platform, Pressable, Text, View } from "react-native";
import type {
  QuotaBarPoint,
  QuotaResetReason,
  QuotaWindowSeries,
} from "../shared/contracts/quota.js";
import { barGap, chartCanvasSide } from "./chart.js";
import { cycleChartGeometry, multiCycleResetSummaries } from "./cycleChart.js";
import {
  CHART_BODY_HEIGHT,
  CHART_GAP,
  CycleHistoryPlot,
  EstimatedBarFill,
  INLINE_PLOT_HEIGHT,
  RESET_STRIP_HEIGHT,
  RightYAxis,
  X_AXIS_HEIGHT,
  Y_AXIS_WIDTH,
} from "./CycleHistoryPlot.js";
import { withAlpha } from "./glass.js";
import { GridLines, ResetLines } from "./HistoryChartGuides.js";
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
  presentResetReasons,
  QUOTA_PLOT_INSET_X,
  quotaChartGeometry,
  quotaChartSvg,
  resetLabelPlacements,
  resetMarkerIndices,
  resetReasonByBucket,
  resetReasonVisual,
  slotRemainingPct,
  type QuotaChartGeometry,
  type QuotaSlot,
} from "./quotaChart.js";
import { formatShortDate, formatShortDateTime } from "./quotaSnapshots.js";
import { useMaskEmails } from "./RedactedText.js";
import { GAP, RADIUS, roles, space, TABULAR, TEXT, WEIGHT } from "./scale.js";
import { Segmented, textStyles, useMeasuredWidth } from "./ui.js";
import { ChartTooltip, type Pointer, SvgPlotLayer, useChartPointer } from "./UsageChart.js";
import {
  accountChipLabel,
  matchWindowHistory,
  windowHistoryRangeOptions,
  type MatchedAccountHistory,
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
  readonly codexAccountCount?: number | null | undefined;
  readonly loading: boolean;
  readonly passiveScanPending?: boolean;
  readonly error?: unknown;
}

interface ActiveAccountLayer {
  readonly matched: MatchedAccountHistory;
  readonly series: QuotaWindowSeries;
  readonly color: string;
  readonly geometry: QuotaChartGeometry;
}

const ProfileChips = memo(function ProfileChips({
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
  const role = roles(theme);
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
        padding: space(1),
        borderRadius: RADIUS.md,
        backgroundColor: role.track,
        gap: GAP.inline,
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
                gap: GAP.inline,
                paddingHorizontal: space(2),
                paddingVertical: space(1),
                minHeight: 22,
                maxWidth: 160,
                borderRadius: RADIUS.sm,
                borderWidth: 1,
                borderColor: active ? role.border : "transparent",
                backgroundColor: active ? role.background : "transparent",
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
                color: active ? role.foreground : role.muted,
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
});

const ResetLegend = memo(function ResetLegend({
  theme,
  reasons,
}: {
  readonly theme: PluginTheme;
  readonly reasons: readonly QuotaResetReason[];
}) {
  if (reasons.length === 0) return null;
  return (
    <View
      testID="reset-reason-legend"
      style={{
        flexDirection: "row",
        flexWrap: "wrap",
        alignItems: "center",
        gap: GAP.group,
        paddingTop: space(1),
      }}
    >
      {reasons.map((reason) => {
        const visual = resetReasonVisual(reason, theme);
        return (
          <View key={reason} style={{ flexDirection: "row", alignItems: "center", gap: GAP.inline }}>
            <View
              style={{
                width: 10,
                height: 0,
                borderTopWidth: 1.5,
                borderStyle: "dashed",
                borderColor: visual.color,
              }}
            />
            <Text style={{ color: roles(theme).muted, ...TEXT["2xs"] }}>
              {visual.legendLabel}
            </Text>
          </View>
        );
      })}
    </View>
  );
});

const InlineTooltip = memo(function InlineTooltip({
  theme,
  layer,
  displayMode,
  index,
  bar,
  resetReason,
  resetSummary,
  pointer,
  plotWidth,
}: {
  readonly theme: PluginTheme;
  readonly layer: ActiveAccountLayer;
  readonly displayMode: LimitDisplayMode;
  readonly index: number;
  readonly bar: QuotaBarPoint;
  readonly resetReason?: QuotaResetReason;
  readonly resetSummary?: string;
  readonly pointer: Pointer;
  readonly plotWidth: number;
}) {
  const role = roles(theme);
  const muted = { color: role.muted, ...TEXT.xs } as const;
  const slot = layer.geometry.slots[index];
  const rawRemaining = slotRemainingPct(bar, slot);
  const pct = rawRemaining === null ? null : limitDisplayPercent(rawRemaining, displayMode);
  const estimated = slot?.kind === "estimated";
  const resetHere = bar.hasReset || resetReason !== undefined;
  const resetVisual = resetHere ? resetReasonVisual(resetReason ?? "scheduled", theme) : null;

  return (
    <ChartTooltip
      theme={theme}
      pointer={pointer}
      plot={{ width: plotWidth, height: INLINE_PLOT_HEIGHT }}
      variant="window"
    >
      <Text style={[muted, { ...TEXT["2xs"] }]}>
        {`${formatShortDateTime(bar.bucketStartMs)} – ${formatShortDateTime(bar.bucketEndMs)}`}
      </Text>
      <View
        style={{
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
          gap: GAP.related,
        }}
      >
        <View style={{ flexDirection: "row", alignItems: "center", gap: GAP.inline }}>
          <View
            style={{
              width: 8,
              height: 8,
              borderRadius: RADIUS.sm,
              backgroundColor: estimated ? role.background : layer.color,
              borderWidth: estimated ? 1.5 : 0,
              borderColor: layer.color,
            }}
          />
          <Text style={muted}>{displayMode === "used" ? "Used" : "Remaining"}</Text>
        </View>
        <View style={{ flexDirection: "row", alignItems: "center", gap: GAP.inline }}>
          {resetVisual ? (
            <Text style={{ color: resetVisual.color, ...TEXT["2xs"], fontWeight: WEIGHT.medium }}>
              {resetSummary ? `${resetVisual.shortLabel} · ${resetSummary}` : resetVisual.shortLabel}
            </Text>
          ) : null}
          <Text
            style={{
              color: role.foreground,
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
    </ChartTooltip>
  );
});

const MultiCycleBarColumn = memo(function MultiCycleBarColumn({
  slot,
  displayMode,
  color,
  slotWidth,
  dimmed,
  hovered,
}: {
  readonly slot: QuotaSlot;
  readonly displayMode: LimitDisplayMode;
  readonly color: string;
  readonly slotWidth: number;
  readonly dimmed: boolean;
  readonly hovered: boolean;
}) {
  if (slot.kind === "empty") {
    return <View style={{ flex: 1, height: "100%" }} />;
  }
  const shownPct = limitDisplayPercent(slot.remainingPct, displayMode);
  const heightPx = Math.max(4, Math.round((shownPct / 100) * INLINE_PLOT_HEIGHT));
  return (
    <View
      style={{
        flex: 1,
        height: "100%",
        justifyContent: "flex-end",
        opacity: dimmed ? 0.55 : 1,
      }}
    >
      {slot.kind === "estimated" ? (
        <EstimatedBarFill color={color} height={heightPx} width={slotWidth} />
      ) : (
        <View
          style={{
            width: "100%",
            height: heightPx,
            borderTopLeftRadius: 3,
            borderTopRightRadius: 3,
            backgroundColor: color,
            opacity: hovered ? 1 : 0.85,
          }}
        />
      )}
    </View>
  );
});

const MultiCycleBarTrack = memo(function MultiCycleBarTrack({
  slots,
  displayMode,
  color,
  plotWidth,
  activeIndex,
}: {
  readonly slots: readonly QuotaSlot[];
  readonly displayMode: LimitDisplayMode;
  readonly color: string;
  readonly plotWidth: number;
  readonly activeIndex: number | null;
}) {
  const barCount = slots.length;
  const slotWidth = Math.max(4, Math.ceil((plotWidth || 240) / Math.max(1, barCount)));
  return (
    <View
      pointerEvents="none"
      style={{
        flex: 1,
        flexDirection: "row",
        alignItems: "flex-end",
        gap: barGap(plotWidth, barCount),
      }}
    >
      {slots.map((slot, idx) => (
        <MultiCycleBarColumn
          key={`bar-${idx}`}
          slot={slot}
          displayMode={displayMode}
          color={color}
          slotWidth={slotWidth}
          dimmed={activeIndex !== null && activeIndex !== idx}
          hovered={activeIndex === idx}
        />
      ))}
    </View>
  );
});

const MultiCyclePlotInteractive = memo(function MultiCyclePlotInteractive({
  theme,
  windowId,
  windowLabel,
  effectiveMode,
  displayMode,
  range,
  resolvedSelection,
  activeLayer,
  resetIndices,
  resetReasons,
  resetSummaries,
  svgMarkup,
  svgSide,
  plotWidth,
  onPlotLayout,
}: {
  readonly theme: PluginTheme;
  readonly windowId: string;
  readonly windowLabel: string;
  readonly effectiveMode: "line" | "bar";
  readonly displayMode: LimitDisplayMode;
  readonly range: WindowHistoryRange;
  readonly resolvedSelection: number;
  readonly activeLayer: ActiveAccountLayer;
  readonly resetIndices: readonly number[];
  readonly resetReasons: ReadonlyMap<number, QuotaResetReason>;
  readonly resetSummaries: ReadonlyMap<number, string>;
  readonly svgMarkup: string | null;
  readonly svgSide: number;
  readonly plotWidth: number;
  readonly onPlotLayout: (event: LayoutChangeEvent) => void;
}) {
  const role = roles(theme);
  const referenceBars = activeLayer.series.bars;
  const barCount = referenceBars.length;
  const {
    plotRef,
    shown: pointer,
    clear: clearPointer,
    handleLayout,
    handlers,
  } = useChartPointer(
    onPlotLayout,
    plotWidth,
    barCount,
    effectiveMode === "line" ? "points" : "slots",
    effectiveMode === "line" ? QUOTA_PLOT_INSET_X : 0,
  );

  useEffect(() => {
    clearPointer();
  }, [clearPointer, range, effectiveMode, resolvedSelection]);

  const activeIndex =
    pointer && barCount > 0 ? Math.min(barCount - 1, Math.max(0, pointer.index)) : null;
  const referenceHoveredBar = activeIndex !== null ? referenceBars[activeIndex] ?? null : null;

  return (
    <View
      ref={plotRef}
      testID={`window-history-plot-${windowId}`}
      onLayout={handleLayout}
      style={{ flex: 1, position: "relative", overflow: "visible" }}
    >
      <GridLines theme={theme} height={INLINE_PLOT_HEIGHT} />
      <ResetLines
        testIDPrefix="reset-line"
        theme={theme}
        resetIndices={resetIndices}
        resetReasons={resetReasons}
        count={barCount}
        mode={effectiveMode}
        xs={activeLayer.geometry.xs}
        plotWidth={plotWidth}
      />

      {effectiveMode === "line" ? (
        <SvgPlotLayer
          height={INLINE_PLOT_HEIGHT}
          svg={svgMarkup}
          side={svgSide}
          color={activeLayer.color}
        />
      ) : (
        <MultiCycleBarTrack
          slots={activeLayer.geometry.slots}
          displayMode={displayMode}
          color={activeLayer.color}
          plotWidth={plotWidth}
          activeIndex={activeIndex}
        />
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
              left: (activeLayer.geometry.xs[activeIndex] ?? 0) - 0.5,
              width: 1,
              backgroundColor: withAlpha(role.muted, 0.45),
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
                  borderRadius: RADIUS.sm,
                  backgroundColor: estimated ? role.background : activeLayer.color,
                  borderWidth: 2,
                  borderColor: estimated ? activeLayer.color : role.background,
                }}
              />
            );
          })()}
        </>
      ) : null}

      {/* Full-area interactive pointer target */}
      <Pressable
        accessibilityRole="image"
        accessibilityLabel={`${windowLabel} quota history chart`}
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
          resetReason={resetReasons.get(activeIndex)}
          resetSummary={resetSummaries.get(activeIndex)}
          pointer={pointer}
          plotWidth={plotWidth}
        />
      ) : null}
    </View>
  );
});

const historyMessage = {
  height: CHART_BODY_HEIGHT,
  alignItems: "center",
  justifyContent: "center",
  paddingHorizontal: space(3),
  gap: GAP.inline,
} as const;

export const WindowHistoryChart = memo(function WindowHistoryChart({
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
  codexAccountCount,
  loading,
  passiveScanPending = false,
  error,
}: WindowHistoryChartProps) {
  const role = roles(theme);
  const provider = knownProvider(pool.driver);
  const rangeOptions = useMemo(
    () => windowHistoryRangeOptions(hasActiveCycle),
    [hasActiveCycle],
  );
  const matched = useMemo(
    () => matchWindowHistory(pool, limitWindow, series, codexAccountCount),
    [pool, limitWindow, series, codexAccountCount],
  );
  const seriesColor = useMemo(() => {
    const raw = provider ? providerColors(theme)[provider] : role.foreground;
    return ensureChartContrast(raw, role.background, role.foreground);
  }, [provider, theme]);
  const isMultiAccount = matched.length > 1;
  const effectiveMode: "line" | "bar" = !drawsSvgImages || mode === "bar" ? "bar" : "line";
  const isCycleRange = range === "cycle";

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

  const hasPopulatedBars = useMemo(
    () =>
      (selectedEntry?.series?.bars ?? []).some(
        (bar) => typeof bar.remainingPct === "number" && Number.isFinite(bar.remainingPct),
      ),
    [selectedEntry],
  );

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

  const hasHistory = isCycleRange ? (cycleGeometry?.observedRuns.length ?? 0) > 0 : hasPopulatedBars;
  const backfilling = provider === "codex" && passiveScanPending && !error;
  const waitingForHistory = (loading || backfilling) && !hasHistory;
  const historyFailed = error && (isCycleRange ? !hasPopulatedBars : !activeLayer);

  const referenceBars = activeLayer?.series.bars ?? [];
  const barCount = referenceBars.length;

  const resetIndices = useMemo(() => {
    if (!activeLayer) return [];
    return resetMarkerIndices(activeLayer.series.bars, activeLayer.series.resets);
  }, [activeLayer]);

  const resetReasons = useMemo(() => {
    if (!activeLayer) return new Map<number, QuotaResetReason>();
    return resetReasonByBucket(activeLayer.series.bars, activeLayer.series.resets);
  }, [activeLayer]);

  const legendReasons = useMemo(() => presentResetReasons(resetReasons), [resetReasons]);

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

  const resetSummaries = useMemo(() => {
    if (!activeLayer) return new Map<number, string>();
    return multiCycleResetSummaries(
      activeLayer.series.bars,
      activeLayer.series.resets,
      displayMode,
    );
  }, [activeLayer, displayMode]);

  const svgMarkup = useMemo(() => {
    if (effectiveMode !== "line" || plotWidth <= 0 || !activeLayer) return null;
    return quotaChartSvg(activeLayer.geometry, activeLayer.color);
  }, [effectiveMode, plotWidth, activeLayer]);

  const svgSide = Math.max(1, chartCanvasSide({ width: plotWidth, height: INLINE_PLOT_HEIGHT }));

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
    <View style={{ gap: GAP.related, minWidth: 0 }}>
      {/* Compact inline toolbar: account profile chips (left) + range selector (right) */}
      <View
        style={{
          flexDirection: "row",
          flexWrap: "wrap",
          alignItems: "center",
          justifyContent: "space-between",
          gap: GAP.related,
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
            if (parsed === 7 || parsed === 30) onRangeChange(parsed);
          }}
        />
      </View>

      {waitingForHistory ? (
        <View
          testID={isCycleRange ? `window-history-loading-${limitWindow.id}` : undefined}
          style={{ height: CHART_BODY_HEIGHT, alignItems: "center", justifyContent: "center", gap: GAP.related }}
        >
          {/* Measure the plot during the RPC so the first line uses the final axis width. */}
          <View
            pointerEvents="none"
            onLayout={onPlotLayout}
            style={{ position: "absolute", top: 0, left: 0, right: Y_AXIS_WIDTH, height: INLINE_PLOT_HEIGHT }}
          />
          <ActivityIndicator size="small" color={role.muted} />
          <Text style={text.label}>Loading history…</Text>
        </View>
      ) : historyFailed ? (
        <View accessibilityRole="alert" style={historyMessage}>
          <Text style={[text.label, { textAlign: "center" }]}>
            Unable to load quota history for this window.
          </Text>
        </View>
      ) : cycleGeometry ? (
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
      ) : !activeLayer ? (
        <View style={historyMessage}>
          <Text style={[text.body, { fontWeight: WEIGHT.medium, textAlign: "center" }]}>
            {isCycleRange ? "No active cycle for this account" : "No history recorded yet"}
          </Text>
          <Text style={[text.label, { textAlign: "center" }]}>
            {isCycleRange
              ? "Select another range to view recorded history."
              : "Snapshots build up automatically as you view Limits or finish turns."}
          </Text>
        </View>
      ) : (
        <View style={{ gap: CHART_GAP }}>
          {/* Reset label strip (single-account view only so multi-account stays uncluttered) */}
          <View style={{ flexDirection: "row", height: RESET_STRIP_HEIGHT }}>
            <View style={{ flex: 1, position: "relative" }}>
              {resetLabels.map((item, i) => {
                const summary = resetSummaries.get(item.index);
                const reason = resetReasons.get(item.index) ?? "scheduled";
                const visual = resetReasonVisual(reason, theme);
                const nextItem = resetLabels[i + 1];
                const roomPx =
                  !compact && item.leftPx !== undefined
                    ? nextItem?.leftPx !== undefined
                      ? nextItem.leftPx - item.leftPx
                      : plotWidth - item.leftPx
                    : 0;
                const labelText =
                  summary && roomPx >= 115
                    ? `${visual.shortLabel} · ${summary}`
                    : visual.shortLabel;
                return (
                  <Text
                    key={`reset-lbl-${item.index}`}
                    numberOfLines={1}
                    style={{
                      position: "absolute",
                      left: item.leftPx !== undefined ? item.leftPx : `${item.leftPct}%`,
                      top: 0,
                      color: visual.color,
                      fontWeight: reason === "scheduled" ? WEIGHT.normal : WEIGHT.medium,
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
            <MultiCyclePlotInteractive
              theme={theme}
              windowId={limitWindow.id}
              windowLabel={limitWindow.label}
              effectiveMode={effectiveMode}
              displayMode={displayMode}
              range={range}
              resolvedSelection={resolvedSelection}
              activeLayer={activeLayer}
              resetIndices={resetIndices}
              resetReasons={resetReasons}
              resetSummaries={resetSummaries}
              svgMarkup={svgMarkup}
              svgSide={svgSide}
              plotWidth={plotWidth}
              onPlotLayout={onPlotLayout}
            />

            <RightYAxis theme={theme} />
          </View>

          {/* X-axis */}
          <View style={{ flexDirection: "row", height: X_AXIS_HEIGHT }}>
            <View style={{ flex: 1, flexDirection: "row", justifyContent: "space-between" }}>
              <Text style={{ color: role.muted, ...TEXT["2xs"], fontVariant: TABULAR }}>
                {firstBar ? formatShortDate(firstBar.bucketStartMs) : ""}
              </Text>
              <Text style={{ color: role.muted, ...TEXT["2xs"], fontVariant: TABULAR }}>
                {midBar ? formatShortDate(midBar.bucketStartMs) : ""}
              </Text>
              <Text style={{ color: role.muted, ...TEXT["2xs"], fontVariant: TABULAR }}>
                Now
              </Text>
            </View>
            <View style={{ width: Y_AXIS_WIDTH }} />
          </View>
          <ResetLegend theme={theme} reasons={legendReasons} />
        </View>
      )}
    </View>
  );
});
