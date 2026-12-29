import type { PluginTheme } from "@getpaseo/plugin";
import { memo, type ReactNode, useMemo } from "react";
import { Text, View } from "react-native";
import type { QuotaResetReason } from "../shared/contracts/quota.js";
import { GAP, roles, space, TABULAR, TEXT, WEIGHT } from "./scale.js";
import type { ChartStyle } from "./chart.js";
import { presentResetReasons, QUOTA_PLOT_HEIGHT, type ResetLabelPlacement, resetReasonVisual } from "./quotaChart.js";

export const GridLines = memo(function GridLines({
  theme,
  height,
  opacity = 0.4,
}: {
  readonly theme: PluginTheme;
  readonly height: number;
  readonly opacity?: number;
}) {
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
            top: pos === 1 ? height - 1 : Math.round(pos * height),
            height: 1,
            backgroundColor: roles(theme).border,
            opacity: pos === 1 ? 0.8 : opacity,
          }}
        />
      ))}
    </>
  );
});

export const ResetLines = memo(function ResetLines({
  theme,
  resetIndices,
  testIDPrefix,
  resetReasons,
  count,
  mode,
  xs,
  plotWidth,
}: {
  readonly theme: PluginTheme;
  readonly testIDPrefix: string;
  readonly resetIndices: readonly number[];
  readonly resetReasons: ReadonlyMap<number, QuotaResetReason>;
  readonly count: number;
  readonly mode: ChartStyle;
  readonly xs: readonly number[];
  readonly plotWidth: number;
}) {
  return (
    <>
      {resetIndices.map((idx) => {
        const px = mode === "line" && plotWidth > 0 ? xs[idx] : undefined;
        const fraction = mode === "bar"
          ? idx / Math.max(1, count)
          : count <= 1 ? 0.5 : idx / (count - 1);
        const reason = resetReasons.get(idx) ?? "scheduled";
        const visual = resetReasonVisual(reason, theme);
        return (
          <View
            key={`reset-${idx}`}
            testID={`${testIDPrefix}-${reason}-${idx}`}
            pointerEvents="none"
            style={{
              position: "absolute",
              left: px !== undefined ? px - 0.5 : `${Math.min(100, Math.max(0, fraction * 100))}%`,
              top: -4,
              bottom: 0,
              width: 0,
              borderLeftWidth: 1,
              borderStyle: "dashed",
              borderColor: visual.color,
            }}
          />
        );
      })}
    </>
  );
});

export const WINDOW_PLOT = { height: 136, axis: 36, strip: 16, gap: GAP.inline } as const;
export const PLAN_PLOT = { height: QUOTA_PLOT_HEIGHT, axis: 42, strip: 18, gap: GAP.related } as const;
export const X_AXIS_HEIGHT = TEXT["2xs"].lineHeight;

export function historyPlotHeight(plot: typeof WINDOW_PLOT | typeof PLAN_PLOT) {
  return plot.strip + plot.height + X_AXIS_HEIGHT + plot.gap * 2;
}

export function RightYAxis({ theme, width }: { readonly theme: PluginTheme; readonly width: number }) {
  const label = { color: roles(theme).muted, ...TEXT["2xs"], fontVariant: TABULAR };
  return (
    <View style={{ width, paddingLeft: space(2), justifyContent: "space-between", alignItems: "flex-end" }}>
      {["100%", "50%", "0%"].map((value) => <Text key={value} style={label}>{value}</Text>)}
    </View>
  );
}

interface WindowLabels {
  readonly width: number;
  readonly compact: boolean;
  readonly summaries: ReadonlyMap<number, string>;
}

function resetSummary(
  labels: readonly ResetLabelPlacement[],
  index: number,
  windowLabels: WindowLabels | undefined,
) {
  const item = labels[index];
  if (!windowLabels || windowLabels.compact || item?.leftPx === undefined) return;
  const right = labels[index + 1]?.leftPx ?? windowLabels.width;
  return right - item.leftPx >= 115 ? windowLabels.summaries.get(item.index) : undefined;
}

export function HistoryPlotFrame({
  theme, labels, reasons, first, middle, windowLabels, children,
}: {
  readonly theme: PluginTheme;
  readonly labels: readonly ResetLabelPlacement[];
  readonly reasons: ReadonlyMap<number, QuotaResetReason>;
  readonly first: string;
  readonly middle: string;
  readonly windowLabels?: WindowLabels;
  readonly children: ReactNode;
}) {
  const inline = windowLabels !== undefined;
  const { height, axis, strip, gap } = inline ? WINDOW_PLOT : PLAN_PLOT;
  const legend = useMemo(() => presentResetReasons(reasons), [reasons]);
  const label = { color: roles(theme).muted, ...TEXT["2xs"] };
  const tick = inline ? { ...label, fontVariant: TABULAR } : label;
  return (
    <View style={{ gap }}>
      <View style={{ flexDirection: "row", height: strip }}>
        <View style={{ flex: 1, position: "relative" }}>
          {labels.map((item, index) => {
            const reason = reasons.get(item.index) ?? "scheduled";
            const visual = resetReasonVisual(reason, theme);
            const summary = resetSummary(labels, index, windowLabels);
            return (
              <Text
                key={item.index}
                numberOfLines={inline ? 1 : undefined}
                style={{
                  position: "absolute",
                  left: item.leftPx ?? `${item.leftPct}%`,
                  ...(inline ? { top: 0 } : { bottom: 0 }),
                  color: visual.color,
                  fontWeight: reason === "scheduled" ? WEIGHT.normal : WEIGHT.medium,
                  ...TEXT["2xs"],
                }}
              >
                {summary ? `${visual.shortLabel} · ${summary}` : visual.shortLabel}
              </Text>
            );
          })}
        </View>
        <View style={{ width: axis }} />
      </View>
      <View style={{ flexDirection: "row", alignItems: "stretch", height }}>
        {children}
        <RightYAxis theme={theme} width={axis} />
      </View>
      <View style={{ flexDirection: "row", ...(inline ? { height: X_AXIS_HEIGHT } : { minHeight: X_AXIS_HEIGHT }) }}>
        <View
          style={{
            flex: 1,
            flexDirection: "row",
            justifyContent: "space-between",
            alignItems: inline ? "stretch" : "center",
          }}
        >
          <Text style={tick}>{first}</Text>
          <Text style={tick}>{middle}</Text>
          <Text style={tick}>Now</Text>
        </View>
        <View style={{ width: axis }} />
      </View>
      {legend.length > 0 ? (
        <View
          testID={inline ? "reset-reason-legend" : "plan-reset-reason-legend"}
          style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: GAP.group, paddingTop: space(1) }}
        >
          {legend.map((reason) => {
            const visual = resetReasonVisual(reason, theme);
            return (
              <View key={reason} style={{ flexDirection: "row", alignItems: "center", gap: GAP.inline }}>
                <View style={{ width: 10, height: 0, borderTopWidth: 1.5, borderStyle: "dashed", borderColor: visual.color }} />
                <Text style={label}>{visual.legendLabel}</Text>
              </View>
            );
          })}
        </View>
      ) : null}
    </View>
  );
}
