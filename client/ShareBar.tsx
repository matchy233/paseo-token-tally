// Ported from T3 Code (MIT, Copyright (c) 2026 T3 Tools Inc.):
// apps/web/src/components/usage/UsageShareBar.tsx.
import type { PluginTheme } from "@getpaseo/plugin";
import { memo, type ReactNode, useMemo } from "react";
import { Text, View } from "react-native";
import type { ShareSegment } from "./aggregate.js";
import { formatPercent } from "./format.js";
import { TABULAR } from "./scale.js";
import { Section, textStyles } from "./ui.js";

export const ShareBar = memo(function ShareBar({
  theme,
  title,
  segments,
  format,
  aside,
}: {
  readonly theme: PluginTheme;
  readonly title: string;
  readonly segments: readonly ShareSegment[];
  readonly format: (value: number) => string;
  readonly aside?: ReactNode;
}) {
  const text = textStyles(theme);
  const visible = useMemo(() => segments.filter((segment) => segment.value > 0), [segments]);
  const total = useMemo(
    () => visible.reduce((sum, segment) => sum + segment.value, 0),
    [visible],
  );
  if (total <= 0) return null;
  return (
    <Section theme={theme} title={title} aside={aside} gap={10}>
      <View aria-hidden style={{ flexDirection: "row", height: 8, gap: 2 }}>
        {visible.map((segment, index) => (
          <View
            key={segment.label}
            style={{
              // Grow factors summing under 1 leave part of the track empty.
              flexGrow: (segment.value / total) * 100,
              flexBasis: 0,
              minWidth: 4,
              backgroundColor: theme.colors.foreground,
              opacity: segment.ink,
              borderRadius: 2,
              borderTopLeftRadius: index === 0 ? 4 : 2,
              borderBottomLeftRadius: index === 0 ? 4 : 2,
              borderTopRightRadius: index === visible.length - 1 ? 4 : 2,
              borderBottomRightRadius: index === visible.length - 1 ? 4 : 2,
            }}
          />
        ))}
      </View>
      <View style={{ flexDirection: "row", flexWrap: "wrap", columnGap: 16, rowGap: 4 }}>
        {visible.map((segment) => (
          <View
            key={segment.label}
            accessibilityLabel={`${segment.label} ${format(segment.value)}, ${formatPercent(segment.value / total)}`}
            style={{ flexDirection: "row", alignItems: "center", gap: 6 }}
          >
            <View
              style={{
                width: 8,
                height: 8,
                borderRadius: 2,
                backgroundColor: theme.colors.foreground,
                opacity: segment.ink,
              }}
            />
            <Text style={text.label}>{segment.label}</Text>
            <Text style={[text.label, { color: theme.colors.foreground, fontVariant: TABULAR }]}>
              {format(segment.value)}
            </Text>
          </View>
        ))}
      </View>
    </Section>
  );
});
