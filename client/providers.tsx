// Ported from T3 Code (MIT, Copyright (c) 2026 T3 Tools Inc.):
// apps/web/src/components/usage/usageProviders.ts (labels and accent colors).
import type { PluginTheme } from "@getpaseo/plugin";
import { Icon } from "@getpaseo/plugin/client/ui";
import { View } from "react-native";
import type { UsageProvider } from "../shared/usage.js";
import { PROVIDER_GLYPHS } from "./glyphs.js";

export { knownProvider, PROVIDER_LABELS } from "./aggregate.js";

/** Codex draws in the theme's ink so it reads in light and dark themes. */
export function providerColors(theme: PluginTheme): Record<UsageProvider, string> {
  return {
    codex: theme.colors.foreground,
    claude: "#d97757",
    grok: theme.colors.foregroundMuted,
    cursor: "#8b8b8b",
    opencode: "#5b9bbd",
    antigravity: "#8c7bd1",
    pi: "#4d9f8a",
    muse: "#0866ff",
    copilot: "#6e7781",
    omp: "#2f9e8f",
    kilo: "#e8a33d",
    hermes: "#c084fc",
    lmstudio: "#0ea5e9",
  };
}

export function ProviderMark({
  provider,
  size,
  theme,
}: {
  readonly provider: UsageProvider | null;
  readonly size: number;
  readonly theme: PluginTheme;
}) {
  if (provider === null) {
    return <Icon name="Bot" size={size} color={theme.colors.foregroundMuted} />;
  }
  return (
    <View style={{ width: size, height: size }}>
      <Icon icon={{ svg: PROVIDER_GLYPHS[provider] }} size={size} color={theme.colors.foreground} />
    </View>
  );
}
