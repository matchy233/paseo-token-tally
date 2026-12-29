// Ported from T3 Code (MIT, Copyright (c) 2026 T3 Tools Inc.):
// apps/web/src/components/usage/usageProviders.ts (labels and accent colors).
import type { PluginTheme } from "@getpaseo/plugin";
import { Icon } from "@getpaseo/plugin/client/ui";
import { memo } from "react";
import { View } from "react-native";
import type { QuotaProvider } from "../shared/contracts/quota.js";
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

/** Codex draws in the theme's ink so it reads in light and dark themes. */
export function providerColors(theme: PluginTheme): Record<QuotaProvider, string> {
  return {
    codex: theme.colors.foreground,
    claude: "#d97757",
    grok: theme.colors.foregroundMuted,
    cursor: "#8b8b8b",
    opencode: "#5b9bbd",
    antigravity: "#8c7bd1",
    pi: "#4d9f8a",
    muse: "#0866ff",
    copilot: "#8534f3",
    omp: "#d646b0",
    kilo: "#e7af36",
    "mistral-vibe": "#fa500f",
  };
}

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
  const color = provider === null ? theme.colors.foregroundMuted : theme.colors.foreground;
  return <ProviderMarkInner provider={provider} size={size} color={color} />;
}
