import type { PluginTheme } from "@getpaseo/plugin";
import { memo, useMemo, useState } from "react";
import { Pressable, Text, View } from "react-native";
import type { QuotaWindowSeries } from "../shared/contracts/quota.js";
import type { ChartStyle } from "./chart.js";
import { cycleChartGeometry } from "./cycleChart.js";
import { CycleHistoryPlot } from "./CycleHistoryPlot.js";
import { historyPlotHeight, QuotaPlot, useQuotaPlot, WINDOW_LOOK as LOOK } from "./HistoryPlot.js";
import {
  type LimitDisplayMode,
  type LimitPool,
  type LimitPoolWindow,
  memberCycleBounds,
} from "./limits.js";
import { knownProvider, providerColors } from "./providers.js";
import { ensureChartContrast } from "./quotaChart.js";
import { finitePct } from "./quotaPlot.js";
import { formatShortDate, formatShortDateTime } from "./quotaSnapshots.js";
import { useMaskEmails } from "./RedactedText.js";
import { GAP, RADIUS, roles, space } from "./scale.js";
import { figures, font, row, spread } from "./style.js";
import { CENTERED_STATE, LoadingState, Segmented, useMeasuredWidth } from "./ui.js";
import {
  accountChipLabel,
  type MatchedAccountHistory,
  matchWindowHistory,
  type WindowHistoryRange,
  windowHistoryRangeOptions,
} from "./windowHistory.js";

interface WindowHistoryChartProps {
  readonly theme: PluginTheme;
  readonly compact: boolean;
  readonly pool: LimitPool;
  readonly window: LimitPoolWindow;
  readonly now: number;
  readonly mode: ChartStyle;
  readonly displayMode: LimitDisplayMode;
  readonly range: WindowHistoryRange;
  readonly hasActiveCycle: boolean;
  readonly onRangeChange: (range: WindowHistoryRange) => void;
  readonly series: readonly QuotaWindowSeries[];
  readonly codexAccountCount: number | null | undefined;
  readonly loading: boolean;
  readonly passiveScanPending: boolean;
  readonly error: unknown;
}

const PLOT_HEIGHT = historyPlotHeight(LOOK);
const MESSAGE = {
  ...CENTERED_STATE,
  height: PLOT_HEIGHT,
  paddingHorizontal: space(3),
  gap: GAP.inline,
} as const;
const CENTERED = { textAlign: "center" } as const;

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
  readonly selected: number | undefined;
  readonly onSelect: (profileNumber: number) => void;
}) {
  const role = roles(theme);
  const maskEmails = useMaskEmails();
  const everyone = accounts.map(({ account }) => account);
  return (
    <View
      accessibilityRole="tablist"
      aria-label="Account history filter"
      style={row(GAP.inline, {
        flexWrap: "wrap",
        padding: space(1),
        borderRadius: RADIUS.md,
        backgroundColor: role.track,
        flexShrink: 1,
        minWidth: 0,
      })}
    >
      {accounts.map((entry) => {
        const { account, profileNumber, series } = entry;
        const active = selected === profileNumber;
        const label = accountChipLabel(entry, everyone, maskEmails);
        return (
          <Pressable
            key={account.key}
            accessibilityRole="tab"
            accessibilityLabel={label}
            aria-selected={active}
            accessibilityState={{ selected: active }}
            onPress={() => onSelect(profileNumber)}
            style={row(GAP.inline, {
              paddingHorizontal: space(2),
              paddingVertical: space(1),
              minHeight: 22,
              maxWidth: 160,
              borderRadius: RADIUS.sm,
              borderWidth: 1,
              borderColor: active ? role.border : "transparent",
              backgroundColor: active ? role.background : "transparent",
              opacity: active || series?.bars.length ? 1 : 0.5,
            })}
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
              style={figures(
                active ? role.foreground : role.muted,
                "2xs",
                active ? "semibold" : "medium",
                { flexShrink: 1 },
              )}
            >
              {label}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
});

export const WindowHistoryChart = memo(function WindowHistoryChart({
  theme,
  compact,
  pool,
  window: limitWindow,
  now,
  mode,
  displayMode,
  range,
  hasActiveCycle,
  onRangeChange,
  series,
  codexAccountCount,
  loading,
  passiveScanPending,
  error,
}: WindowHistoryChartProps) {
  const role = roles(theme);
  const provider = knownProvider(pool.driver);
  const isCycle = range === "cycle";
  const [selected, setSelected] = useState<number | null>(null);
  const [width, onLayout] = useMeasuredWidth(`window-history:${pool.driver}:${limitWindow.id}`);
  const matched = useMemo(
    () => matchWindowHistory(pool, limitWindow, series, codexAccountCount),
    [pool, limitWindow, series, codexAccountCount],
  );
  const color = useMemo(
    () =>
      ensureChartContrast(
        provider ? providerColors(theme)[provider] : role.foreground,
        role.background,
        role.foreground,
      ),
    [provider, theme],
  );
  const options = useMemo(
    () =>
      windowHistoryRangeOptions(hasActiveCycle).map(({ value, label }) => ({
        value: String(value),
        label,
      })),
    [hasActiveCycle],
  );

  const memberOf = ({ account }: MatchedAccountHistory) =>
    limitWindow.members.find((member) => member.account.key === account.key);
  const hasData = (entry: MatchedAccountHistory) => (entry.series?.bars.length ?? 0) > 0;
  const cycles = (entry: MatchedAccountHistory) => {
    const member = memberOf(entry);
    return member !== undefined && memberCycleBounds(member.window, now) !== null;
  };
  const cycling = isCycle ? matched.filter(cycles) : [];
  const entry =
    matched.find(({ profileNumber }) => profileNumber === selected) ??
    cycling.find(hasData) ??
    cycling[0] ??
    matched.find(hasData) ??
    matched[0];
  const history = entry?.series ?? null;
  const member = isCycle && entry ? memberOf(entry) : undefined;
  const cycle = useMemo(
    () =>
      member
        ? cycleChartGeometry({
            bars: history?.bars ?? [],
            resets: history?.resets ?? [],
            member,
            nowMs: now,
            width,
            height: LOOK.height,
            displayMode,
          })
        : null,
    [member, history, now, width, displayMode],
  );
  const plotted = isCycle || !history?.bars.length ? null : history;
  const data = useQuotaPlot(plotted, LOOK, width, mode, color, compact, displayMode);

  const recorded = history?.bars.some((bar) => finitePct(bar.remainingPct) !== null) ?? false;
  const hasHistory = isCycle ? (cycle?.observedRuns.length ?? 0) > 0 : recorded;
  const waiting =
    !hasHistory && (loading || (provider === "codex" && passiveScanPending && !error));
  const failed = error && (isCycle ? !recorded : !plotted);

  const through = isCycle ? history?.historyThroughMs : plotted?.historyThroughMs;
  const throughText =
    typeof through === "number" && Number.isFinite(through)
      ? `Through ${formatShortDateTime(through)}`
      : isCycle
        ? "Current cycle"
        : "";

  const plot = () => {
    if (waiting) {
      return (
        <LoadingState
          theme={theme}
          label="Loading history…"
          height={PLOT_HEIGHT}
          testID={isCycle ? `window-history-loading-${limitWindow.id}` : undefined}
        >
          {/* Measure the plot during the RPC so the first line uses the final axis width. */}
          <View
            pointerEvents="none"
            onLayout={onLayout}
            style={{ position: "absolute", top: 0, left: 0, right: LOOK.axis, height: LOOK.height }}
          />
        </LoadingState>
      );
    }
    if (failed) {
      return (
        <View accessibilityRole="alert" style={MESSAGE}>
          <Text style={font(role.muted, "xs", undefined, CENTERED)}>
            Unable to load quota history for this window.
          </Text>
        </View>
      );
    }
    if (cycle) {
      return (
        <CycleHistoryPlot
          theme={theme}
          compact={compact}
          windowId={limitWindow.id}
          windowLabel={limitWindow.label}
          mode={mode}
          displayMode={displayMode}
          color={color}
          geometry={cycle}
          plotWidth={width}
          onPlotLayout={onLayout}
        />
      );
    }
    if (data) {
      const { bars } = data;
      const middle = bars.length > 2 ? bars[Math.floor(bars.length / 2)] : undefined;
      return (
        <QuotaPlot
          theme={theme}
          data={data}
          label={`${limitWindow.label} quota history chart`}
          testID={`window-history-plot-${limitWindow.id}`}
          dates={[
            formatShortDate(bars[0]!.bucketStartMs),
            middle ? formatShortDate(middle.bucketStartMs) : "",
          ]}
          resetKey={[range, mode, entry?.profileNumber].join(" ")}
          onLayout={onLayout}
        />
      );
    }
    return (
      <View style={MESSAGE}>
        <Text style={font(role.foreground, "sm", "medium", CENTERED)}>
          {isCycle ? "No active cycle for this account" : "No history recorded yet"}
        </Text>
        <Text style={font(role.muted, "xs", undefined, CENTERED)}>
          {isCycle
            ? "Select another range to view recorded history."
            : "Snapshots build up automatically as you view Limits or finish turns."}
        </Text>
      </View>
    );
  };

  return (
    <View style={{ gap: GAP.related, minWidth: 0 }}>
      <View style={spread(GAP.related, { flexWrap: "wrap", minHeight: 26 })}>
        {matched.length > 1 ? (
          <ProfileChips
            theme={theme}
            accounts={matched}
            color={color}
            selected={entry?.profileNumber}
            onSelect={setSelected}
          />
        ) : (
          <Text numberOfLines={1} style={figures(role.muted, "2xs")}>
            {throughText}
          </Text>
        )}
        <Segmented
          theme={theme}
          label={`${limitWindow.label} history range`}
          options={options}
          value={String(range)}
          onChange={(next) => onRangeChange(next === "cycle" ? next : next === "7" ? 7 : 30)}
        />
      </View>
      {plot()}
    </View>
  );
});
