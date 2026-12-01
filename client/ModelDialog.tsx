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

type DialogProps = {
  readonly theme: PluginTheme;
  readonly compact: boolean;
  readonly model: ModelTotals;
  /** The model's own buckets, summarized as the screen summarizes all of them. */
  readonly usage: UsageOverview;
};

export function ModelDialog({
  onClose,
  ...props
}: DialogProps & {
  readonly metric: UsageMetric;
  readonly resolution: UsageResolution;
  readonly onSetPrice?: () => void;
  readonly onClose: () => void;
}) {
  const { theme, model, usage } = props;
  const label = PROVIDER_LABELS[model.provider];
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
        <Text style={textStyles(theme).muted}>
          {model.unpriced ? label : `${label} · ${formatPercent(model.costShare)} of cost`}
        </Text>
        <View style={{ gap: space(8) }}>
          <Stats {...props} />
          {/* Unpriced cost is unknown, not zero, so its trend shows tokens. */}
          <UsageChart
            theme={theme}
            periods={usage.periods}
            providers={[model.provider]}
            metric={model.unpriced ? "tokens" : props.metric}
            resolution={props.resolution}
          />
          <TypeBars {...props} />
        </View>
        <UnpricedFooter {...props} />
      </Modal.Content>
    </Modal>
  );
}

function Stats({ theme, compact, model, usage }: DialogProps) {
  const text = textStyles(theme);
  const figure = { color: theme.colors.foreground, ...TEXT["2xl"], fontWeight: WEIGHT.semibold };
  return (
    <View style={{ flexDirection: "row", flexWrap: "wrap", rowGap: space(4) }}>
      {modelStats(model, usage).map((stat) => (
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

function TypeBars({ theme, compact, model, usage }: DialogProps) {
  const half = { width: compact ? "100%" : "50%", paddingRight: compact ? 0 : space(5) } as const;
  return (
    <View style={{ flexDirection: "row", flexWrap: "wrap", rowGap: space(8) }}>
      {model.unpriced ? null : (
        <View style={half}>
          <ShareBar
            theme={theme}
            title="Cost by type"
            segments={costTypeSegments(usage.categoryCost)}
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
    </View>
  );
}

function UnpricedFooter({
  theme,
  model,
  onSetPrice,
}: DialogProps & { readonly onSetPrice?: () => void }) {
  if (model.unpricedTokens <= 0) return null;
  const verb = Math.round(model.unpricedTokens) === 1 ? "has" : "have";
  return (
    <View
      style={{
        flexDirection: "row",
        flexWrap: "wrap",
        alignItems: "center",
        justifyContent: "space-between",
        gap: space(2),
      }}
    >
      <Text style={textStyles(theme).label}>
        {`${formatTokenCount(model.unpricedTokens)} ${verb} no known price`}
      </Text>
      {onSetPrice ? (
        <TextButton theme={theme} label="Set price" primary onPress={onSetPrice} />
      ) : null}
    </View>
  );
}
