// Ported from T3 Code (MIT, Copyright (c) 2026 T3 Tools Inc.):
// apps/web/src/components/usage/UsageShareBar.tsx.
import type { PluginTheme } from "@getpaseo/plugin";
import { memo, type ReactNode, useMemo } from "react";
import { Text, View } from "react-native";
import type { ShareSegment } from "./aggregate.js";
import { formatPercent } from "./format.js";
import { GAP, RADIUS, roles, TABULAR } from "./scale.js";
import { Section, textStyles } from "./ui.js";

interface ShareValues {
  readonly segments: readonly ShareSegment[];
  readonly format: (value: number) => string;
}

export const ShareBar = memo(function ShareBar({
  theme,
  title,
  segments,
  format,
  aside,
  alternate,
}: ShareValues & {
  readonly theme: PluginTheme;
  readonly title: string;
  readonly alternate?: ShareValues;
  readonly aside?: ReactNode;
}) {
  const visible = useMemo(() => segments.filter((segment) => segment.value > 0), [segments]);
  const total = useMemo(
    () => visible.reduce((sum, segment) => sum + segment.value, 0),
    [visible],
  );
  if (total <= 0) return null;
  const { foreground } = roles(theme);
  return (
    <Section theme={theme} title={title} aside={aside}>
      <View aria-hidden style={{ flexDirection: "row", height: 8, gap: GAP.inline }}>
        {visible.map((segment, index) => (
          <View
            key={segment.label}
            style={{
              // Grow factors summing under 1 leave part of the track empty.
              flexGrow: (segment.value / total) * 100,
              flexBasis: 0,
              minWidth: 4,
              backgroundColor: foreground,
              opacity: segment.ink,
              borderRadius: RADIUS.xs,
              borderTopLeftRadius: index === 0 ? RADIUS.sm : RADIUS.xs,
              borderBottomLeftRadius: index === 0 ? RADIUS.sm : RADIUS.xs,
              borderTopRightRadius: index === visible.length - 1 ? RADIUS.sm : RADIUS.xs,
              borderBottomRightRadius: index === visible.length - 1 ? RADIUS.sm : RADIUS.xs,
            }}
          />
        ))}
      </View>
      <View style={{ flexDirection: "row" }}>
        <Legend theme={theme} segments={visible} format={format} total={total} />
        {alternate ? (
          <Legend
            theme={theme}
            segments={alternate.segments.filter((segment) => segment.value > 0)}
            format={alternate.format}
          />
        ) : null}
      </View>
    </Section>
  );
});

function Legend({
  theme,
  segments,
  format,
  total,
}: ShareValues & { readonly theme: PluginTheme; readonly total?: number }) {
  const role = roles(theme);
  const text = textStyles(theme);
  const measuring = total === undefined;
  // Let the taller legend determine the row height at the current pane width and font size.
  return (
    <View
      aria-hidden={measuring}
      pointerEvents={measuring ? "none" : "auto"}
      style={{
        width: "100%",
        flexDirection: "row",
        flexWrap: "wrap",
        columnGap: GAP.section,
        rowGap: GAP.inline,
        ...(measuring ? { right: "100%", opacity: 0 } : {}),
      }}
    >
      {segments.map((segment) => {
        const value = format(segment.value);
        return (
          <View
            key={segment.label}
            accessibilityLabel={
              measuring ? undefined : `${segment.label} ${value}, ${formatPercent(segment.value / total)}`
            }
            style={{ flexDirection: "row", alignItems: "center", gap: GAP.inline }}
          >
            <View
              style={{
                width: 8,
                height: 8,
                borderRadius: RADIUS.xs,
                backgroundColor: role.foreground,
                opacity: segment.ink,
              }}
            />
            <Text style={text.label}>{segment.label}</Text>
            <Text style={[text.label, { color: role.foreground, fontVariant: TABULAR }]}>
              {value}
            </Text>
          </View>
        );
      })}
    </View>
  );
}
