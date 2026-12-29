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

const PROVIDER_SVG_ICONS: Readonly<Record<QuotaProvider, { readonly svg: string }>> = {
  claude: { svg: PROVIDER_GLYPHS.claude },
  codex: { svg: PROVIDER_GLYPHS.codex },
  antigravity: { svg: PROVIDER_GLYPHS.antigravity },
  pi: { svg: PROVIDER_GLYPHS.pi },
  grok: { svg: PROVIDER_GLYPHS.grok },
  muse: { svg: PROVIDER_GLYPHS.muse },
  opencode: { svg: PROVIDER_GLYPHS.opencode },
  cursor: { svg: PROVIDER_GLYPHS.cursor },
  copilot: { svg: PROVIDER_GLYPHS.copilot },
  omp: { svg: PROVIDER_GLYPHS.omp },
  kilo: { svg: PROVIDER_GLYPHS.kilo },
  "mistral-vibe": { svg: PROVIDER_GLYPHS["mistral-vibe"] },
};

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
      <Icon icon={PROVIDER_SVG_ICONS[provider]} size={size} color={color} />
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
