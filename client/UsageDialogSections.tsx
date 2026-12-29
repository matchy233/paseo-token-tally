import type { PluginTheme } from "@getpaseo/plugin";
import { Text, View } from "react-native";
import {
  costTypeSegments,
  hasSpeedCost,
  type SpeedCost,
  speedCostSegments,
  tokenTypeSegments,
  type UsageOverview,
} from "./aggregate.js";
import { formatTokens, formatUsd } from "./format.js";
import type { ModelStat } from "./modelDetails.js";
import { GAP, roles, space, TABULAR, TEXT, WEIGHT } from "./scale.js";
import { ShareBar } from "./ShareBar.js";
import { textStyles } from "./ui.js";

export function UsageStats({
  theme,
  compact,
  stats,
}: {
  readonly theme: PluginTheme;
  readonly compact: boolean;
  readonly stats: readonly ModelStat[];
}) {
  const text = textStyles(theme);
  const figure = {
    color: roles(theme).foreground,
    ...TEXT["2xl"],
    fontWeight: WEIGHT.semibold,
    fontVariant: TABULAR,
  };
  return (
    <View style={{ flexDirection: "row", flexWrap: "wrap", rowGap: GAP.section }}>
      {stats.map((stat) => (
        <View
          key={stat.label}
          style={{ minWidth: compact ? "50%" : "25%", paddingRight: space(6), gap: GAP.inline }}
        >
          <Text style={text.label}>{stat.label}</Text>
          <Text style={figure}>{stat.value}</Text>
        </View>
      ))}
    </View>
  );
}

export function UsageTypeBars({
  theme,
  compact,
  usage,
  unpriced,
}: {
  readonly theme: PluginTheme;
  readonly compact: boolean;
  readonly usage: UsageOverview;
  readonly unpriced: boolean;
}) {
  const half = { width: compact ? "100%" : "50%", paddingRight: compact ? 0 : space(5) } as const;
  return (
    <View style={{ flexDirection: "row", flexWrap: "wrap", rowGap: GAP.spacious }}>
      {unpriced ? null : (
        <View style={half}>
          <ShareBar
            theme={theme}
            title="Cost by type"
            segments={costTypeSegments(usage)}
            format={formatUsd}
          />
        </View>
      )}
      <View style={half}>
        <ShareBar
          theme={theme}
          title="Tokens by type"
          segments={tokenTypeSegments(usage)}
          format={formatTokens}
        />
      </View>
      {!unpriced && hasSpeedCost(usage.speedCost) ? (
        <View style={half}>
          <SpeedCostBar theme={theme} cost={usage.speedCost} />
        </View>
      ) : null}
    </View>
  );
}

export function SpeedCostBar({
  theme,
  cost,
}: {
  readonly theme: PluginTheme;
  readonly cost: SpeedCost;
}) {
  const text = textStyles(theme);
  return (
    <ShareBar
      theme={theme}
      title="Cost by speed"
      segments={speedCostSegments(cost)}
      format={formatUsd}
      aside={
        <Text style={text.label}>
          {"Premium "}
          <Text style={{ color: roles(theme).foreground, fontVariant: TABULAR }}>
            {formatUsd(cost.premium)}
          </Text>
        </Text>
      }
    />
  );
}
