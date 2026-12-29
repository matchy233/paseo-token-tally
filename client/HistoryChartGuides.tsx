import type { PluginTheme } from "@getpaseo/plugin";
import { memo } from "react";
import { View } from "react-native";
import type { QuotaResetReason } from "../shared/contracts/quota.js";
import { roles } from "./scale.js";
import type { ChartStyle } from "./chart.js";
import { resetReasonVisual } from "./quotaChart.js";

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
