// Ported from T3 Code (MIT, Copyright (c) 2026 T3 Tools Inc.):
// apps/web/src/components/usage/UsageModelDialog.tsx.
import type { PluginTheme } from "@getpaseo/plugin";
import type { ReactNode } from "react";
import { Text, View } from "react-native";
import type { UsageProvider, UsageResolution } from "../shared/usage.js";
import {
  costTypeSegments,
  hasSpeedCost,
  tokenTypeSegments,
  type UsageMetric,
  type UsageOverview,
} from "./aggregate.js";
import type { ChartStyle } from "./chart.js";
import { Dialog, DialogPanel } from "./Dialog.js";
import { formatTokens, formatUsd } from "./format.js";
import { isAllUnpriced, usageStats } from "./modelDetails.js";
import { GAP, roles, space } from "./scale.js";
import { ShareBar, SpeedCostBar } from "./ShareBar.js";
import { figures, grid } from "./style.js";
import { textStyles } from "./ui.js";
import { UsageChart } from "./UsageChart.js";

export interface UsageDialogProps {
  readonly theme: PluginTheme;
  readonly compact: boolean;
  /** The buckets of what the dialog is about, summarized as the screen summarizes all of them. */
  readonly usage: UsageOverview;
  readonly metric: UsageMetric;
  readonly resolution: UsageResolution;
  readonly chartStyle?: ChartStyle;
  readonly onClose: () => void;
}

/** The figures, the trend and the shares of one model or project. */
export function UsageDialog({
  theme,
  compact,
  usage,
  metric,
  resolution,
  chartStyle,
  onClose,
  providers,
  title,
  icon,
  description,
  footer,
  children,
}: UsageDialogProps & {
  readonly providers: readonly UsageProvider[];
  readonly title: string;
  readonly icon?: ReactNode;
  readonly description: string;
  readonly footer?: ReactNode;
  readonly children?: ReactNode;
}) {
  const unpriced = isAllUnpriced(usage);
  const stats = grid(compact ? 2 : 4, GAP.panel, GAP.section);
  const { frame, cell } = grid(compact ? 1 : 2, space(10), GAP.spacious);
  return (
    <Dialog
      theme={theme}
      title={title}
      icon={icon}
      description={description}
      maxWidth={768}
      overlayFrom={640}
      onClose={onClose}
    >
      <DialogPanel beforeFooter={Boolean(footer)}>
        <View style={{ gap: GAP.spacious }}>
          <View style={stats.frame}>
            {usageStats(usage).map(([label, value]) => (
              <View
                key={label}
                // A long figure takes the room it needs.
                style={{
                  ...stats.cell,
                  width: "auto",
                  minWidth: stats.cell.width,
                  gap: space(0.5),
                }}
              >
                <Text style={textStyles(theme).label}>{label}</Text>
                <Text style={figures(roles(theme).foreground, "2xl", "semibold")}>{value}</Text>
              </View>
            ))}
          </View>
          <UsageChart
            theme={theme}
            periods={usage.periods}
            providers={providers}
            // Unpriced cost is unknown, not zero, so its trend shows tokens.
            metric={unpriced ? "tokens" : metric}
            resolution={resolution}
            chartStyle={chartStyle}
            widthCacheKey="usage-chart-dialog"
          />
          <View style={frame}>
            {unpriced ? null : (
              <View style={cell}>
                <ShareBar
                  theme={theme}
                  title="Cost by type"
                  segments={costTypeSegments(usage)}
                  format={formatUsd}
                />
              </View>
            )}
            <View style={cell}>
              <ShareBar
                theme={theme}
                title="Tokens by type"
                segments={tokenTypeSegments(usage)}
                format={formatTokens}
              />
            </View>
            {!unpriced && hasSpeedCost(usage.speedCost) ? (
              <View style={cell}>
                <SpeedCostBar theme={theme} cost={usage.speedCost} />
              </View>
            ) : null}
          </View>
          {children}
        </View>
      </DialogPanel>
      {footer}
    </Dialog>
  );
}
