// Ported from T3 Code (MIT, Copyright (c) 2026 T3 Tools Inc.):
// apps/web/src/components/usage/UsageModelDialog.tsx.
import type { PluginTheme } from "@getpaseo/plugin";
import { Text, View } from "react-native";
import type { UsageResolution } from "../shared/usage.js";
import { Dialog, DialogFooter, DialogPanel } from "./Dialog.js";
import { type ModelTotals, type UsageMetric, type UsageOverview } from "./aggregate.js";
import { formatPercent, formatTokenCount } from "./format.js";
import { modelStats } from "./modelDetails.js";
import { PROVIDER_LABELS, ProviderMark } from "./providers.js";
import { GAP, space } from "./scale.js";
import type { ChartStyle } from "./chart.js";
import { UsageChart } from "./UsageChart.js";
import { UsageStats, UsageTypeBars } from "./UsageDialogSections.js";
import { Button, textStyles } from "./ui.js";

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
  readonly chartStyle?: ChartStyle;
  readonly onSetPrice?: () => void;
  readonly onClose: () => void;
}) {
  const { theme, compact, model, usage } = props;
  const label = PROVIDER_LABELS[model.provider];
  const footer = model.unpricedTokens > 0;
  return (
    <Dialog
      theme={theme}
      title={model.model}
      icon={<ProviderMark provider={model.provider} size={20} theme={theme} />}
      description={model.unpriced ? label : `${label} · ${formatPercent(model.costShare)} of cost`}
      maxWidth={768}
      overlayFrom={640}
      onClose={onClose}
    >
      <DialogPanel beforeFooter={footer}>
        <View style={{ gap: GAP.spacious }}>
          <UsageStats theme={theme} compact={compact} stats={modelStats(model, usage)} />
          {/* Unpriced cost is unknown, not zero, so its trend shows tokens. */}
          <UsageChart
            theme={theme}
            periods={usage.periods}
            providers={[model.provider]}
            metric={model.unpriced ? "tokens" : props.metric}
            resolution={props.resolution}
            chartStyle={props.chartStyle}
            widthCacheKey="usage-chart-model-dialog"
          />
          <UsageTypeBars
            theme={theme}
            compact={compact}
            usage={usage}
            unpriced={model.unpriced}
          />
        </View>
      </DialogPanel>
      {footer ? <UnpricedFooter {...props} /> : null}
    </Dialog>
  );
}

function UnpricedFooter({
  theme,
  model,
  onSetPrice,
}: DialogProps & { readonly onSetPrice?: () => void }) {
  const verb = Math.round(model.unpricedTokens) === 1 ? "has" : "have";
  return (
    <DialogFooter>
      <Text style={textStyles(theme).label}>
        {`${formatTokenCount(model.unpricedTokens)} ${verb} no known price`}
      </Text>
      {onSetPrice ? (
        <Button theme={theme} label="Set price" onPress={onSetPrice} />
      ) : null}
    </DialogFooter>
  );
}
