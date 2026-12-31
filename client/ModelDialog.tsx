// Ported from T3 Code (MIT, Copyright (c) 2026 T3 Tools Inc.):
// apps/web/src/components/usage/UsageModelDialog.tsx.
import { Text } from "react-native";
import type { ModelTotals } from "./aggregate.js";
import { DialogFooter } from "./Dialog.js";
import { formatPercent, formatTokenCount } from "./format.js";
import { PROVIDER_LABELS, ProviderMark } from "./providers.js";
import { ICON } from "./scale.js";
import { Button, textStyles } from "./ui.js";
import { UsageDialog, type UsageDialogProps } from "./UsageDialog.js";

export function ModelDialog({
  model: { provider, model, unpriced, costShare, unpricedTokens },
  onSetPrice,
  ...props
}: UsageDialogProps & {
  readonly model: ModelTotals;
  readonly onSetPrice?: () => void;
}) {
  const { theme } = props;
  const label = PROVIDER_LABELS[provider];
  const verb = Math.round(unpricedTokens) === 1 ? "has" : "have";
  return (
    <UsageDialog
      {...props}
      providers={[provider]}
      title={model}
      icon={<ProviderMark provider={provider} size={ICON["5"]} theme={theme} />}
      description={unpriced ? label : `${label} · ${formatPercent(costShare)} of cost`}
      footer={
        unpricedTokens > 0 ? (
          <DialogFooter>
            <Text style={textStyles(theme).label}>
              {`${formatTokenCount(unpricedTokens)} ${verb} no known price`}
            </Text>
            {onSetPrice ? <Button theme={theme} label="Set price" onPress={onSetPrice} /> : null}
          </DialogFooter>
        ) : null
      }
    />
  );
}
