// Ported from T3 Code (MIT, Copyright (c) 2026 T3 Tools Inc.):
// apps/web/src/components/usage/UsageShareBar.tsx.
import type { PluginTheme } from "@getpaseo/plugin";
import { memo, type ReactNode } from "react";
import { Text, View } from "react-native";
import { type ShareSegment, type SpeedCost, speedCostSegments } from "./aggregate.js";
import { formatPercent, formatUsd } from "./format.js";
import { Dot } from "./plot.js";
import { GAP, RADIUS, roles, space } from "./scale.js";
import { figures, row } from "./style.js";
import { Section, textStyles } from "./ui.js";

interface ShareValues {
  readonly segments: readonly ShareSegment[];
  readonly format: (value: number) => string;
}

const used = (segments: readonly ShareSegment[]) => segments.filter(({ value }) => value > 0);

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
  /** Other values that this bar may show later, which reserve the height their legend needs. */
  readonly alternate?: ShareValues;
  readonly aside?: ReactNode;
}) {
  const shown = used(segments);
  const total = shown.reduce((sum, { value }) => sum + value, 0);
  if (total <= 0) return null;
  const corner = (outer: boolean) => (outer ? RADIUS.sm : RADIUS.xs);
  return (
    <Section theme={theme} title={title} aside={aside} gap={space(2.5)}>
      <View aria-hidden style={{ flexDirection: "row", height: 8, gap: space(0.5) }}>
        {shown.map(({ label, value, ink }, index) => (
          <View
            key={label}
            style={{
              // Grow factors summing under 1 leave part of the track empty.
              flexGrow: (value / total) * 100,
              flexBasis: 0,
              minWidth: 4,
              backgroundColor: roles(theme).foreground,
              opacity: ink,
              borderTopLeftRadius: corner(index === 0),
              borderBottomLeftRadius: corner(index === 0),
              borderTopRightRadius: corner(index === shown.length - 1),
              borderBottomRightRadius: corner(index === shown.length - 1),
            }}
          />
        ))}
      </View>
      <View style={{ flexDirection: "row" }}>
        <Legend theme={theme} segments={shown} format={format} total={total} />
        {alternate ? (
          <Legend theme={theme} segments={used(alternate.segments)} format={alternate.format} />
        ) : null}
      </View>
    </Section>
  );
});

/** Without a `total` it is invisible beside the other one, so that the taller sets the height. */
function Legend({
  theme,
  segments,
  format,
  total,
}: ShareValues & { readonly theme: PluginTheme; readonly total?: number }) {
  const { foreground } = roles(theme);
  const hidden = total === undefined;
  return (
    <View
      aria-hidden={hidden}
      pointerEvents={hidden ? "none" : "auto"}
      style={{
        width: "100%",
        flexDirection: "row",
        flexWrap: "wrap",
        columnGap: GAP.section,
        rowGap: GAP.inline,
        ...(hidden && { right: "100%", opacity: 0 }),
      }}
    >
      {segments.map(({ label, value, ink }) => {
        const amount = format(value);
        return (
          <View
            key={label}
            accessibilityLabel={
              hidden ? undefined : `${label} ${amount}, ${formatPercent(value / total)}`
            }
            style={row(space(1.5))}
          >
            <Dot radius={RADIUS.xs} fill={foreground} opacity={ink} />
            <Text style={textStyles(theme).label}>{label}</Text>
            <Text style={figures(foreground, "label")}>{amount}</Text>
          </View>
        );
      })}
    </View>
  );
}

export function SpeedCostBar({
  theme,
  cost,
}: {
  readonly theme: PluginTheme;
  readonly cost: SpeedCost;
}) {
  return (
    <ShareBar
      theme={theme}
      title="Cost by speed"
      segments={speedCostSegments(cost)}
      format={formatUsd}
      aside={
        <Text style={textStyles(theme).label}>
          {"Premium "}
          <Text style={figures(roles(theme).foreground, "label")}>{formatUsd(cost.premium)}</Text>
        </Text>
      }
    />
  );
}
