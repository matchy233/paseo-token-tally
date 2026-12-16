import type { PluginTheme } from "@getpaseo/plugin";
import { Text, View } from "react-native";
import { costTypeSegments, tokenTypeSegments, type UsageOverview } from "./aggregate.js";
import { formatTokens, formatUsd } from "./format.js";
import { useT } from "./messages.js";
import type { ModelStat } from "./modelDetails.js";
import { space, TABULAR, TEXT, WEIGHT } from "./scale.js";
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
    color: theme.colors.foreground,
    ...TEXT["2xl"],
    fontWeight: WEIGHT.semibold,
    fontVariant: TABULAR,
  };
  return (
    <View style={{ flexDirection: "row", flexWrap: "wrap", rowGap: space(4) }}>
      {stats.map((stat) => (
        <View
          key={stat.label}
          style={{ minWidth: compact ? "50%" : "25%", paddingRight: space(6), gap: space(0.5) }}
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
  const { t } = useT();
  const half = { width: compact ? "100%" : "50%", paddingRight: compact ? 0 : space(5) } as const;
  return (
    <View style={{ flexDirection: "row", flexWrap: "wrap", rowGap: space(8) }}>
      {unpriced ? null : (
        <View style={half}>
          <ShareBar
            theme={theme}
            title={t("overview.costByType")}
            segments={costTypeSegments(usage.categoryCost, t)}
            format={formatUsd}
          />
        </View>
      )}
      <View style={half}>
        <ShareBar
          theme={theme}
          title={t("overview.tokensByType")}
          segments={tokenTypeSegments(usage, t)}
          format={formatTokens}
        />
      </View>
    </View>
  );
}
