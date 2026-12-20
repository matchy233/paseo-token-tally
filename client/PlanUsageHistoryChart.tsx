import type { PluginTheme } from "@getpaseo/plugin";
import { Icon } from "@getpaseo/plugin/client/ui";
import { useEffect, useMemo, useState } from "react";
import { Platform, Pressable, Text, View } from "react-native";
import type { QuotaBarPoint, QuotaWindowSeries } from "../shared/contracts/quota.js";
import type { UsageProvider } from "../shared/contracts/usage.js";
import { PROVIDER_LABELS } from "./aggregate.js";
import {
  chartCanvasSide,
  type ChartStyle,
  tooltipPlacement,
} from "./chart.js";
import { glassStyle, withAlpha } from "./glass.js";
import { hatchCanvasSide, hatchSvg } from "./limitBar.js";
import { drawsSvgImages } from "./platform.js";
import { ProviderMark, providerColors } from "./providers.js";
import {
  ensureChartContrast,
  QUOTA_PLOT_HEIGHT,
  quotaChartGeometry,
  quotaChartSvg,
  resetMarkerIndices,
  type QuotaSlot,
} from "./quotaChart.js";
import {
  formatRelativeTime,
  formatShortDate,
  formatShortDateTime,
  quotaSeriesKey,
  sortQuotaSeries,
} from "./quotaSnapshots.js";
import { redactText, sensitiveParts } from "./redaction.js";
import { RADIUS, TABULAR, TEXT, WEIGHT } from "./scale.js";
import { Segmented, SelectMenu, textStyles, useMeasuredWidth } from "./ui.js";
import { type Pointer, useChartPointer } from "./UsageChart.js";

const Y_AXIS_WIDTH = 42;
const SELECTOR_ROW_HEIGHT = 28;
const HEADLINE_ROW_MIN_HEIGHT = 58;
const RESET_STRIP_HEIGHT = 18;
const X_AXIS_ROW_MIN_HEIGHT = 16;
const INNER_PANEL_PADDING = 16;
const INNER_PANEL_GAP = 14;
const CHART_GAP = 6;
const INNER_PANEL_MIN_HEIGHT =
  INNER_PANEL_PADDING * 2 +
  HEADLINE_ROW_MIN_HEIGHT +
  INNER_PANEL_GAP +
  RESET_STRIP_HEIGHT +
  CHART_GAP +
  QUOTA_PLOT_HEIGHT +
  CHART_GAP +
  X_AXIS_ROW_MIN_HEIGHT;
const CARD_MIN_HEIGHT = 438;

export interface PlanUsageHistoryChartProps {
  readonly theme: PluginTheme;
  readonly compact: boolean;
  readonly series: readonly QuotaWindowSeries[];
  readonly visible: ReadonlySet<UsageProvider>;
  readonly days: 7 | 30;
  readonly onDaysChange?: (days: 7 | 30) => void;
  readonly chartStyle?: ChartStyle;
  readonly onChartStyleChange?: (style: ChartStyle) => void;
  readonly now: number;
  readonly loading?: boolean;
  readonly error?: unknown;
  /** Optional `provider\0email` → 1-based profile index matching the limit cards. */
  readonly accountProfiles?: ReadonlyMap<string, number>;
}

function resetReasonSuffix(
  reason: QuotaWindowSeries["mostRecentResetReason"],
  observed: boolean,
): string {
  if (!observed) return " (est.)";
  if (reason === "credit_redeemed") return " · credit";
  if (reason === "rebound") return " · rebound";
  return "";
}

function ResetMetaBadge({
  theme,
  label,
  primary,
  secondary,
}: {
  readonly theme: PluginTheme;
  readonly label: string;
  readonly primary: string;
  readonly secondary?: string;
}) {
  const text = textStyles(theme);
  return (
    <View
      style={{
        paddingHorizontal: 10,
        paddingVertical: 6,
        borderRadius: RADIUS.md,
        borderWidth: 1,
        borderColor: theme.colors.border,
        backgroundColor: theme.colors.surface1,
        gap: 1,
      }}
    >
      <Text style={[text.label, { ...TEXT["2xs"] }]}>{label}</Text>
      <Text style={[text.body, { fontWeight: WEIGHT.medium, fontVariant: TABULAR }]}>{primary}</Text>
      {secondary ? (
        <Text style={[text.label, { ...TEXT["2xs"], fontVariant: TABULAR }]}>{secondary}</Text>
      ) : null}
    </View>
  );
}

function hasSensitiveText(text: string): boolean {
  return sensitiveParts(text).some((part) => part.sensitive);
}

/** Assigns a stable 1-based Profile number to every email-labeled account per provider. */
function buildProfileNumbers(
  ordered: readonly QuotaWindowSeries[],
  accountProfiles?: ReadonlyMap<string, number>,
): ReadonlyMap<string, number> {
  const assigned = new Map<string, number>();
  const usedByProvider = new Map<string, Set<number>>();

  const markUsed = (provider: string, num: number) => {
    let used = usedByProvider.get(provider);
    if (!used) {
      used = new Set();
      usedByProvider.set(provider, used);
    }
    used.add(num);
  };

  if (accountProfiles) {
    for (const [key, num] of accountProfiles) {
      const sep = key.indexOf("\0");
      if (sep > 0) markUsed(key.slice(0, sep), num);
    }
  }

  for (const entry of ordered) {
    const label = entry.accountLabel.trim();
    if (!label || !hasSensitiveText(label)) continue;
    const accountId = `${entry.provider}\0${entry.accountKey.trim().toLowerCase()}`;
    if (assigned.has(accountId)) continue;

    const emailPart = sensitiveParts(label)
      .find((part) => part.sensitive)
      ?.text.toLowerCase();
    const fromPool =
      accountProfiles?.get(accountId) ??
      accountProfiles?.get(`${entry.provider}\0${label.toLowerCase()}`) ??
      (emailPart ? accountProfiles?.get(`${entry.provider}\0${emailPart}`) : undefined);

    if (fromPool !== undefined) {
      assigned.set(accountId, fromPool);
      markUsed(entry.provider, fromPool);
      continue;
    }

    const used = usedByProvider.get(entry.provider);
    let next = 1;
    while (used?.has(next)) next += 1;
    assigned.set(accountId, next);
    markUsed(entry.provider, next);
  }

  return assigned;
}

/** Non-PII series label matching Limits card badges (`Provider · Profile N · Window`). */
function formatSeriesLabel(
  entry: QuotaWindowSeries,
  duplicateWindows: ReadonlySet<string>,
  profileNumbers: ReadonlyMap<string, number>,
): string {
  const groupKey = `${entry.provider}\0${entry.windowId}`;
  const label = entry.accountLabel.trim();
  let accountPart = "";
  if (duplicateWindows.has(groupKey) && label && label.toLowerCase() !== entry.provider) {
    if (hasSensitiveText(label)) {
      const num = profileNumbers.get(`${entry.provider}\0${entry.accountKey.trim().toLowerCase()}`);
      accountPart = num !== undefined ? `Profile ${num}` : "Profile";
    } else {
      accountPart = label;
    }
  }
  return [PROVIDER_LABELS[entry.provider], accountPart, redactText(entry.windowLabel)]
    .filter(Boolean)
    .join(" · ");
}

function QuotaTooltip({
  theme,
  bar,
  slot,
  color,
  pointer,
  plotWidth,
}: {
  readonly theme: PluginTheme;
  readonly bar: QuotaBarPoint;
  readonly slot: QuotaSlot | null;
  readonly color: string;
  readonly pointer: Pointer;
  readonly plotWidth: number;
}) {
  const [size, setSize] = useState<{ width: number; height: number } | null>(null);
  const place = tooltipPlacement(
    pointer,
    size ?? { width: 0, height: 0 },
    { width: plotWidth, height: QUOTA_PLOT_HEIGHT },
  );
  const pct =
    slot && slot.kind !== "empty"
      ? Math.round(slot.remainingPct)
      : typeof bar.remainingPct === "number" && Number.isFinite(bar.remainingPct)
        ? Math.round(Math.max(0, Math.min(100, bar.remainingPct)))
        : null;
  const isEstimated = slot?.kind === "estimated";
  const muted = { color: theme.colors.foregroundMuted, ...TEXT.xs } as const;
  return (
    <View
      pointerEvents="none"
      onLayout={(event) =>
        setSize({ width: event.nativeEvent.layout.width, height: event.nativeEvent.layout.height })
      }
      style={{
        position: "absolute",
        zIndex: 10,
        left: place.left,
        top: place.top,
        opacity: size ? 1 : 0,
        minWidth: 160,
        maxWidth: Math.max(160, plotWidth),
        paddingHorizontal: 10,
        paddingVertical: 8,
        borderRadius: 12,
        borderWidth: 1,
        borderColor: withAlpha(theme.colors.border, 0.5),
        ...glassStyle(theme.colors.surface0, Platform.OS === "web"),
        shadowColor: "#000",
        shadowOpacity: 0.1,
        shadowRadius: 15,
        shadowOffset: { width: 0, height: 10 },
        gap: 3,
      }}
    >
      <Text style={[muted, { ...TEXT["2xs"] }]}>
        {`${formatShortDateTime(bar.bucketStartMs)} – ${formatShortDateTime(bar.bucketEndMs)}`}
      </Text>
      <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 12 }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
          <View
            style={{
              width: 8,
              height: 8,
              borderRadius: 4,
              backgroundColor: isEstimated ? theme.colors.surface0 : color,
              borderWidth: isEstimated ? 1.5 : 0,
              borderColor: color,
            }}
          />
          <Text style={muted}>Remaining</Text>
        </View>
        <Text style={{ color: theme.colors.foreground, ...TEXT.xs, fontWeight: WEIGHT.semibold, fontVariant: TABULAR }}>
          {pct === null ? "No data" : isEstimated ? `~${pct}%` : `${pct}%`}
        </Text>
      </View>
      {isEstimated ? (
        <Text style={[muted, { ...TEXT["2xs"] }]}>Estimated · no snapshots in period</Text>
      ) : null}
      {bar.hasReset ? <Text style={[muted, { ...TEXT["2xs"] }]}>Reset detected</Text> : null}
    </View>
  );
}

function GridLines({ theme }: { readonly theme: PluginTheme }) {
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
            top: pos === 1 ? QUOTA_PLOT_HEIGHT - 1 : Math.round(pos * QUOTA_PLOT_HEIGHT),
            height: 1,
            backgroundColor: theme.colors.border,
            opacity: pos === 1 ? 0.8 : 0.45,
          }}
        />
      ))}
    </>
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
  readonly mode: ChartStyle;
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
            key={`reset-line-${idx}`}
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

function HistoryCardFrame({
  theme,
  headerControls,
  selector,
  children,
}: {
  readonly theme: PluginTheme;
  readonly headerControls: React.ReactNode;
  readonly selector?: React.ReactNode;
  readonly children: React.ReactNode;
}) {
  const text = textStyles(theme);
  return (
    <View
      testID="quota-history-card"
      style={{
        minHeight: CARD_MIN_HEIGHT,
        borderRadius: 12,
        borderWidth: 1,
        borderColor: theme.colors.border,
        backgroundColor: theme.colors.surface1,
        padding: 16,
        gap: 14,
      }}
    >
      {/* Card Header */}
      <View
        style={{
          flexDirection: "row",
          flexWrap: "wrap",
          alignItems: "flex-start",
          justifyContent: "space-between",
          gap: 10,
          zIndex: 40,
        }}
      >
        <View style={{ gap: 2, flexShrink: 1 }}>
          <Text style={{ color: theme.colors.foreground, ...TEXT.base, fontWeight: WEIGHT.semibold }}>
            Recent plan usage
          </Text>
          <Text style={text.label}>How your activity draws down your allowance</Text>
        </View>
        {headerControls}
      </View>

      {/* Series Selector row (always reserved so state transitions never shift layout) */}
      <View
        testID="quota-history-selector-row"
        style={{ flexDirection: "row", alignItems: "center", minHeight: SELECTOR_ROW_HEIGHT, zIndex: 35 }}
      >
        {selector ?? null}
      </View>

      {/* Inner surface0 chart panel (shared height across loading/empty/error/ready) */}
      <View
        testID="quota-history-panel"
        style={{
          minHeight: INNER_PANEL_MIN_HEIGHT,
          borderRadius: 8,
          borderWidth: 1,
          borderColor: theme.colors.border,
          backgroundColor: theme.colors.surface0,
          padding: INNER_PANEL_PADDING,
          gap: INNER_PANEL_GAP,
        }}
      >
        {children}
      </View>
    </View>
  );
}

export function PlanUsageHistoryChart({
  theme,
  compact,
  series,
  visible,
  days,
  onDaysChange,
  chartStyle: controlledChartStyle,
  onChartStyleChange,
  now,
  loading = false,
  error,
  accountProfiles,
}: PlanUsageHistoryChartProps) {
  const [localChartStyle, setLocalChartStyle] = useState<ChartStyle>("line");
  const requestedStyle = controlledChartStyle ?? localChartStyle;
  const setChartStyle = onChartStyleChange ?? setLocalChartStyle;
  const mode: ChartStyle = !drawsSvgImages || requestedStyle === "bar" ? "bar" : "line";

  const ordered = useMemo(() => sortQuotaSeries(series, visible), [series, visible]);
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [plotWidth, onPlotLayout] = useMeasuredWidth("quota-history-chart");

  const duplicateWindows = useMemo(() => {
    const counts = new Map<string, number>();
    for (const entry of ordered) {
      const key = `${entry.provider}\0${entry.windowId}`;
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    const dups = new Set<string>();
    for (const [key, count] of counts) {
      if (count > 1) dups.add(key);
    }
    return dups;
  }, [ordered]);

  const profileNumbers = useMemo(
    () => buildProfileNumbers(ordered, accountProfiles),
    [ordered, accountProfiles],
  );

  const active = useMemo(() => {
    if (ordered.length === 0) return null;
    if (selectedKey !== null) {
      const found = ordered.find((entry) => quotaSeriesKey(entry) === selectedKey);
      if (found) return found;
    }
    return ordered[0]!;
  }, [ordered, selectedKey]);

  const bars = active?.bars ?? [];
  const pointer = useChartPointer(plotWidth, bars.length, mode === "bar" ? "slots" : "points");
  const activeSeriesKey = active ? quotaSeriesKey(active) : null;

  useEffect(() => {
    pointer.clear();
  }, [activeSeriesKey, days, mode]);

  const text = textStyles(theme);

  const headerControls = (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 8, flexShrink: 0 }}>
      {drawsSvgImages ? (
        <Segmented
          theme={theme}
          label="Quota chart style"
          value={mode}
          onChange={setChartStyle}
          options={[
            { value: "line" as const, label: "Line" },
            { value: "bar" as const, label: "Bar" },
          ]}
        />
      ) : null}
      {onDaysChange ? (
        <Segmented
          theme={theme}
          label="Quota history window"
          value={String(days) as "7" | "30"}
          onChange={(next) => onDaysChange(next === "7" ? 7 : 30)}
          options={[
            { value: "7" as const, label: "7d" },
            { value: "30" as const, label: "30d" },
          ]}
        />
      ) : null}
    </View>
  );

  if (active === null) {
    const rawError = error instanceof Error ? error.message : error ? String(error) : null;
    const errorMessage = rawError ? redactText(rawError) : null;
    return (
      <HistoryCardFrame theme={theme} headerControls={headerControls}>
        <View
          testID="quota-history-state-viewport"
          style={{
            flex: 1,
            minHeight: QUOTA_PLOT_HEIGHT,
            alignItems: "center",
            justifyContent: "center",
          }}
        >
          {loading ? (
            <Text style={text.label}>Loading plan usage history…</Text>
          ) : errorMessage ? (
            <Text
              accessibilityRole="alert"
              style={[text.label, { color: theme.colors.statusDanger, textAlign: "center" }]}
            >
              Unable to load plan usage history: {errorMessage}
            </Text>
          ) : (
            <Text style={[text.label, { textAlign: "center" }]}>
              Quota history records automatically as agents run and when Limits is opened.
            </Text>
          )}
        </View>
      </HistoryCardFrame>
    );
  }

  const seriesColor = ensureChartContrast(
    providerColors(theme)[active.provider],
    theme.colors.surface0,
    theme.colors.foreground,
    3,
  );
  const geometry = quotaChartGeometry(
    bars,
    active.resets,
    plotWidth,
    QUOTA_PLOT_HEIGHT,
    active.nextResetAtMs,
  );
  const resetIndices = resetMarkerIndices(bars, active.resets);
  const activeLabel = formatSeriesLabel(active, duplicateWindows, profileNumbers);
  const safePlanLabel = active.planLabel ? redactText(active.planLabel) : null;
  const seriesOptions = ordered.map((entry) => {
    const key = quotaSeriesKey(entry);
    return {
      value: key,
      label: formatSeriesLabel(entry, duplicateWindows, profileNumbers),
      leading: <ProviderMark provider={entry.provider} size={13} theme={theme} />,
    };
  });

  const shownPointer = pointer.shown;
  const hoveredIndex = shownPointer?.index ?? null;
  const hoveredBar =
    hoveredIndex !== null && hoveredIndex >= 0 && hoveredIndex < bars.length
      ? bars[hoveredIndex]!
      : null;

  const firstStartMs = bars[0]?.bucketStartMs ?? now - days * 86_400_000;
  const midStartMs =
    bars[Math.floor(bars.length / 2)]?.bucketStartMs ?? now - (days / 2) * 86_400_000;
  const headlinePct =
    active.currentRemainingPct !== null ? Math.round(active.currentRemainingPct) : null;
  const headlineSub =
    active.historyThroughMs !== null
      ? `History through ${formatShortDateTime(active.historyThroughMs)}`
      : "No snapshots yet";
  const hasFutureNextReset = active.nextResetAtMs !== null && active.nextResetAtMs > now;

  const hoveredX =
    hoveredIndex === null || bars.length === 0
      ? 0
      : mode === "line"
        ? geometry.xs[hoveredIndex] ?? 0
        : (plotWidth / bars.length) * hoveredIndex + plotWidth / bars.length / 2;
  const hoveredSlot =
    hoveredIndex !== null && hoveredIndex >= 0 && hoveredIndex < geometry.slots.length
      ? geometry.slots[hoveredIndex]!
      : null;
  const hoveredY = hoveredSlot && hoveredSlot.kind !== "empty" ? hoveredSlot.y : null;
  const hoveredEstimated = hoveredSlot?.kind === "estimated";
  const barSlotWidth = Math.max(6, Math.ceil((plotWidth || 320) / Math.max(1, bars.length)));

  return (
    <HistoryCardFrame
      theme={theme}
      headerControls={headerControls}
      selector={
        <SelectMenu
          theme={theme}
          label="Quota series"
          options={seriesOptions}
          value={quotaSeriesKey(active)}
          onChange={setSelectedKey}
          align="start"
          outline
          menuMinWidth={240}
        />
      }
    >
      {/* Static Headline % + Reset Badges (never mutated on hover) */}
      <View
        style={{
          minHeight: HEADLINE_ROW_MIN_HEIGHT,
          flexDirection: compact ? "column" : "row",
          alignItems: "flex-start",
          justifyContent: "space-between",
          gap: 12,
        }}
      >
        <View style={{ gap: 2 }}>
          <View style={{ flexDirection: "row", alignItems: "baseline", gap: 8, flexWrap: "wrap" }}>
            <Text
              style={{
                color: theme.colors.foreground,
                ...TEXT["4xl"],
                fontWeight: WEIGHT.semibold,
                fontVariant: TABULAR,
              }}
            >
              {headlinePct === null ? "—" : `${headlinePct}%`}
            </Text>
            <Text style={text.label}>
              {`${activeLabel}${safePlanLabel ? ` (${safePlanLabel})` : ""}`}
            </Text>
          </View>
          <Text style={text.label}>{headlineSub}</Text>
        </View>

          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
            <ResetMetaBadge
              theme={theme}
              label="Most recent reset"
              primary={
                active.mostRecentResetAtMs !== null
                  ? formatShortDateTime(active.mostRecentResetAtMs)
                  : "Not observed yet"
              }
              secondary={
                active.mostRecentResetAtMs !== null
                  ? `${formatRelativeTime(active.mostRecentResetAtMs, now)}${resetReasonSuffix(
                      active.mostRecentResetReason,
                      active.mostRecentResetObserved,
                    )}`
                  : undefined
              }
            />
            {hasFutureNextReset ? (
              <ResetMetaBadge
                theme={theme}
                label="Next reset"
                primary={formatRelativeTime(active.nextResetAtMs!, now)}
                secondary={formatShortDateTime(active.nextResetAtMs!)}
              />
            ) : null}
          </View>
        </View>

        {/* Chart Area */}
        <View style={{ gap: 6 }}>
          {/* Reset label strip above top gridline */}
          <View style={{ flexDirection: "row", alignItems: "flex-end", height: 18 }}>
            <View style={{ flex: 1, position: "relative", height: 18 }}>
              {resetIndices.map((idx, orderIdx) => {
                if (orderIdx > 0 && idx - resetIndices[orderIdx - 1]! < 5) return null;
                const px = mode === "line" && plotWidth > 0 ? geometry.xs[idx] : undefined;
                const leftPct =
                  mode === "line"
                    ? bars.length <= 1
                      ? 50
                      : (idx / (bars.length - 1)) * 100
                    : (idx / Math.max(1, bars.length)) * 100;
                return (
                  <Text
                    key={`reset-label-${idx}`}
                    style={[
                      text.label,
                      {
                        position: "absolute",
                        left:
                          px !== undefined
                            ? Math.min(Math.max(0, plotWidth - 36), Math.max(0, px))
                            : `${Math.min(88, Math.max(0, leftPct))}%`,
                        bottom: 0,
                        ...TEXT["2xs"],
                      },
                    ]}
                  >
                    Reset
                  </Text>
                );
              })}
            </View>
            <View style={{ width: Y_AXIS_WIDTH }} />
          </View>

          {/* Plot + Right Y-Axis */}
          <View style={{ flexDirection: "row", alignItems: "stretch" }}>
            <Pressable
              ref={pointer.plotRef}
              accessibilityRole="image"
              accessibilityLabel={redactText(
                `Plan usage history chart for ${activeLabel}. Point at or tap to inspect values.`,
              )}
              onLayout={onPlotLayout}
              {...pointer.handlers}
              style={[
                { flex: 1, height: QUOTA_PLOT_HEIGHT, position: "relative" },
                Platform.OS === "web" ? { cursor: "auto" } : null,
              ]}
            >
              <GridLines theme={theme} />
              <ResetLines
                theme={theme}
                resetIndices={resetIndices}
                count={bars.length}
                mode={mode}
                xs={geometry.xs}
                plotWidth={plotWidth}
              />

              {mode === "line" && plotWidth > 0 ? (
                <View
                  pointerEvents="none"
                  style={{ width: plotWidth, height: QUOTA_PLOT_HEIGHT, overflow: "hidden" }}
                >
                  <View
                    style={{
                      position: "absolute",
                      top: 0,
                      left: 0,
                      width: chartCanvasSide(geometry),
                      height: chartCanvasSide(geometry),
                    }}
                  >
                    <Icon
                      icon={{ svg: quotaChartSvg(geometry, seriesColor) }}
                      size={chartCanvasSide(geometry)}
                      color={seriesColor}
                    />
                  </View>
                </View>
              ) : (
                <View
                  pointerEvents="none"
                  style={{
                    flex: 1,
                    height: QUOTA_PLOT_HEIGHT,
                    flexDirection: "row",
                    alignItems: "flex-end",
                    gap: bars.length > 48 ? 2 : 3,
                  }}
                >
                  {bars.map((bar, index) => {
                    const slot = geometry.slots[index];
                    const pct = slot && slot.kind !== "empty" ? slot.remainingPct : null;
                    const isEstimated = slot?.kind === "estimated";
                    const barHeight =
                      pct === null
                        ? 0
                        : pct <= 0
                          ? isEstimated
                            ? 3
                            : 2
                          : Math.max(isEstimated ? 4 : 3, Math.round((pct / 100) * QUOTA_PLOT_HEIGHT));
                    const isHovered = hoveredIndex === index;
                    const hatchSide = isEstimated ? hatchCanvasSide(barSlotWidth, barHeight) : 0;
                    return (
                      <View
                        key={bar.bucketStartMs}
                        style={{
                          flex: 1,
                          height: QUOTA_PLOT_HEIGHT,
                          justifyContent: "flex-end",
                          alignItems: "center",
                        }}
                      >
                        {pct !== null ? (
                          isEstimated ? (
                            <View
                              testID="quota-estimated-bar"
                              style={{
                                width: "100%",
                                height: barHeight,
                                borderTopLeftRadius: 3,
                                borderTopRightRadius: 3,
                                overflow: "hidden",
                                borderWidth: 1,
                                borderStyle: "dashed",
                                borderColor: withAlpha(seriesColor, 0.7),
                                backgroundColor: withAlpha(seriesColor, 0.08),
                                opacity: hoveredIndex === null || isHovered ? 1 : 0.5,
                              }}
                            >
                              {barHeight >= 4 ? (
                                <View
                                  pointerEvents="none"
                                  style={{
                                    position: "absolute",
                                    left: 0,
                                    top: 0,
                                    width: hatchSide,
                                    height: hatchSide,
                                    opacity: 0.25,
                                  }}
                                >
                                  <Icon
                                    icon={{ svg: hatchSvg(hatchSide, barHeight, seriesColor) }}
                                    size={hatchSide}
                                    color={seriesColor}
                                  />
                                </View>
                              ) : null}
                            </View>
                          ) : (
                            <View
                              style={{
                                width: "100%",
                                height: barHeight,
                                borderTopLeftRadius: 3,
                                borderTopRightRadius: 3,
                                backgroundColor: seriesColor,
                                opacity: hoveredIndex === null || isHovered ? 1 : 0.5,
                              }}
                            />
                          )
                        ) : null}
                      </View>
                    );
                  })}
                </View>
              )}

              {shownPointer && hoveredBar && plotWidth > 0 ? (
                <>
                  <View
                    pointerEvents="none"
                    style={{
                      position: "absolute",
                      left: hoveredX,
                      top: 0,
                      bottom: 0,
                      width: 1,
                      backgroundColor: theme.colors.foregroundMuted,
                    }}
                  />
                  {mode === "line" && hoveredY !== null ? (
                    <View
                      pointerEvents="none"
                      style={{
                        position: "absolute",
                        left: hoveredX - 4,
                        top: hoveredY - 4,
                        width: 8,
                        height: 8,
                        borderRadius: 4,
                        backgroundColor: hoveredEstimated ? theme.colors.surface0 : seriesColor,
                        borderWidth: hoveredEstimated ? 2 : 1.5,
                        borderColor: hoveredEstimated ? seriesColor : theme.colors.surface0,
                      }}
                    />
                  ) : null}
                  <QuotaTooltip
                    theme={theme}
                    bar={hoveredBar}
                    slot={hoveredSlot}
                    color={seriesColor}
                    pointer={shownPointer}
                    plotWidth={plotWidth}
                  />
                </>
              ) : null}
            </Pressable>

            <View
              style={{
                width: Y_AXIS_WIDTH,
                height: QUOTA_PLOT_HEIGHT,
                justifyContent: "space-between",
                alignItems: "flex-end",
                paddingLeft: 8,
              }}
            >
              <Text style={[text.label, { ...TEXT["2xs"], fontVariant: TABULAR }]}>100%</Text>
              <Text style={[text.label, { ...TEXT["2xs"], fontVariant: TABULAR }]}>50%</Text>
              <Text style={[text.label, { ...TEXT["2xs"], fontVariant: TABULAR }]}>0%</Text>
            </View>
          </View>

          <View style={{ flexDirection: "row", alignItems: "center", minHeight: X_AXIS_ROW_MIN_HEIGHT }}>
            <View
              style={{
                flex: 1,
                flexDirection: "row",
                alignItems: "center",
                justifyContent: "space-between",
              }}
            >
              <Text style={[text.label, { ...TEXT["2xs"] }]}>{formatShortDate(firstStartMs)}</Text>
              <Text style={[text.label, { ...TEXT["2xs"] }]}>{formatShortDate(midStartMs)}</Text>
              <Text style={[text.label, { ...TEXT["2xs"] }]}>Now</Text>
            </View>
            <View style={{ width: Y_AXIS_WIDTH }} />
          </View>
        </View>
    </HistoryCardFrame>
  );
}
