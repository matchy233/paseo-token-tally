// Ported from T3 Code (MIT, Copyright (c) 2026 T3 Tools Inc.):
// apps/web/src/components/usage/UsageModelDialog.tsx.
import type { PluginTheme } from "@getpaseo/plugin";
import { Modal } from "@getpaseo/plugin/client/ui";
import { Text, View } from "react-native";
import type { UsageResolution } from "../shared/usage.js";
import {
  costTypeSegments,
  type ModelTotals,
  tokenTypeSegments,
  type UsageMetric,
  type UsageOverview,
} from "./aggregate.js";
import { formatPercent, formatTokenCount, formatTokens, formatUsd } from "./format.js";
import { modelStats } from "./modelDetails.js";
import { PROVIDER_LABELS, ProviderMark } from "./providers.js";
import { space, TEXT, WEIGHT } from "./scale.js";
import { TextButton } from "./SettingsControls.js";
import { ShareBar } from "./ShareBar.js";
import { UsageChart } from "./UsageChart.js";
import { textStyles } from "./ui.js";

export function ModelDialog({
  theme,
  compact,
  model,
  usage,
  metric,
  resolution,
  onSetPrice,
  onClose,
}: {
  readonly theme: PluginTheme;
  readonly compact: boolean;
  readonly model: ModelTotals;
  /** The model's own buckets, summarized as the screen summarizes all of them. */
  readonly usage: UsageOverview;
  readonly metric: UsageMetric;
  readonly resolution: UsageResolution;
  readonly onSetPrice?: () => void;
  readonly onClose: () => void;
}) {
  const text = textStyles(theme);
  const label = PROVIDER_LABELS[model.provider];
  const halves = { width: compact ? "100%" : "50%", paddingRight: compact ? 0 : space(5) } as const;
  return (
    <Modal
      title={model.model}
      icon={<ProviderMark provider={model.provider} size={20} theme={theme} />}
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <Modal.Content>
        <Text style={text.muted}>
          {model.unpriced ? label : `${label} · ${formatPercent(model.costShare)} of cost`}
        </Text>
        <View style={{ gap: space(8) }}>
          <View style={{ flexDirection: "row", flexWrap: "wrap", rowGap: space(4) }}>
            {modelStats(model, usage).map((stat) => (
              <View
                key={stat.label}
                style={{ minWidth: compact ? "50%" : "25%", paddingRight: space(6), gap: space(0.5) }}
              >
                <Text style={text.label}>{stat.label}</Text>
                <Text
                  style={{ color: theme.colors.foreground, ...TEXT["2xl"], fontWeight: WEIGHT.semibold }}
                >
                  {stat.value}
                </Text>
              </View>
            ))}
          </View>
          {/* Unpriced cost is unknown, not zero, so its trend shows tokens. */}
          <UsageChart
            theme={theme}
            periods={usage.periods}
            providers={[model.provider]}
            metric={model.unpriced ? "tokens" : metric}
            resolution={resolution}
          />
          <View style={{ flexDirection: "row", flexWrap: "wrap", rowGap: space(8) }}>
            {model.unpriced ? null : (
              <View style={halves}>
                <ShareBar
                  theme={theme}
                  title="Cost by type"
                  segments={costTypeSegments(usage.categoryCost)}
                  format={formatUsd}
                />
              </View>
            )}
            <View style={halves}>
              <ShareBar
                theme={theme}
                title="Tokens by type"
                segments={tokenTypeSegments(usage)}
                format={formatTokens}
              />
            </View>
          </View>
        </View>
        {model.unpricedTokens > 0 ? (
          <View
            style={{
              flexDirection: "row",
              flexWrap: "wrap",
              alignItems: "center",
              justifyContent: "space-between",
              gap: space(2),
            }}
          >
            <Text style={text.label}>{unpricedTokensText(model.unpricedTokens)}</Text>
            {onSetPrice ? (
              <TextButton theme={theme} label="Set price" primary onPress={onSetPrice} />
            ) : null}
          </View>
        ) : null}
      </Modal.Content>
    </Modal>
  );
}

function unpricedTokensText(tokens: number): string {
  const verb = Math.round(tokens) === 1 ? "has" : "have";
  return `${formatTokenCount(tokens)} ${verb} no known price`;
}
