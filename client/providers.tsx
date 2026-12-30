// Ported from T3 Code (MIT, Copyright (c) 2026 T3 Tools Inc.):
// apps/web/src/components/usage/usageProviders.ts (labels and accent colors).
import type { PluginTheme } from "@getpaseo/plugin";
import { Icon } from "@getpaseo/plugin/client/ui";
import { memo } from "react";
import { View } from "react-native";
import type { QuotaProvider } from "../shared/contracts/quota.js";
import { roles } from "./scale.js";
import { PROVIDER_GLYPHS } from "./glyphs.js";

export { knownProvider, PROVIDER_LABELS } from "./aggregate.js";
export { providerColors } from "./palette.js";

const ProviderMarkInner = memo(function ProviderMarkInner({
  provider,
  size,
  color,
}: {
  readonly provider: QuotaProvider | null;
  readonly size: number;
  readonly color: string;
}) {
  if (provider === null) {
    return <Icon name="Bot" size={size} color={color} />;
  }
  return (
    <View style={{ width: size, height: size }}>
      <Icon icon={PROVIDER_GLYPHS[provider]} size={size} color={color} />
    </View>
  );
});

export function ProviderMark({
  provider,
  size,
  theme,
}: {
  readonly provider: QuotaProvider | null;
  readonly size: number;
  readonly theme: PluginTheme;
}) {
  const role = roles(theme);
  const color = provider === null ? role.muted : role.foreground;
  return <ProviderMarkInner provider={provider} size={size} color={color} />;
}
