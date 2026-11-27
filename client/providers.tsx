// Ported from T3 Code (MIT, Copyright (c) 2026 T3 Tools Inc.):
// apps/web/src/components/usage/usageProviders.ts (labels and accent colors).
import type { PluginTheme } from "@getpaseo/plugin";
import { Icon } from "@getpaseo/plugin/client/ui";
import { View } from "react-native";
import type { UsageProvider } from "../shared/usage.js";
import { ANTIGRAVITY_GLYPH_SVG, CLAUDE_GLYPH_SVG, OPENAI_GLYPH_SVG } from "./glyphs.js";

export { knownProvider, PROVIDER_LABELS } from "./aggregate.js";

const GLYPHS: Record<UsageProvider, string> = {
  claude: CLAUDE_GLYPH_SVG,
  codex: OPENAI_GLYPH_SVG,
  antigravity: ANTIGRAVITY_GLYPH_SVG,
};

/** Codex draws in the theme's ink so it reads in light and dark themes. */
export function providerColors(theme: PluginTheme): Record<UsageProvider, string> {
  return { codex: theme.colors.foreground, claude: "#d97757", antigravity: "#8c7bd1" };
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
      <Icon icon={{ svg: GLYPHS[provider] }} size={size} color={theme.colors.foreground} />
    </View>
  );
}
