import type { PluginTheme } from "@getpaseo/plugin";
import { Icon } from "@getpaseo/plugin/client/ui";
import { useState } from "react";
import { ActivityIndicator, Pressable, View } from "react-native";
import { ICON, RADIUS, roles, space } from "./scale.js";

const variants = {
  row: { size: space(6), icon: ICON["3.5"], style: { borderRadius: RADIUS.lg } },
  close: {
    size: space(8), icon: ICON["4"],
    style: { position: "absolute", top: space(2), right: space(2), borderRadius: RADIUS.lg },
  },
  header: { size: space(7), icon: ICON["4"], style: { flexShrink: 0, borderRadius: RADIUS.md } },
  account: { size: space(5), icon: ICON["3.5"], style: {} },
} as const;

const centered = { alignItems: "center", justifyContent: "center" } as const;

export function IconButton({
  theme, icon, label, variant = "row", busy, busyLabel, disabled = busy, onPress,
}: {
  readonly theme: PluginTheme;
  readonly icon: string;
  readonly label: string;
  readonly variant?: keyof typeof variants;
  readonly busy?: boolean;
  readonly busyLabel?: string;
  readonly disabled?: boolean;
  readonly onPress: (() => void) | undefined;
}) {
  const [hovered, setHovered] = useState(false);
  const { size, icon: iconSize, style } = variants[variant];
  const frame = { ...centered, width: size, height: size, ...style };
  if (!onPress) return <View aria-hidden pointerEvents="none" style={frame} />;

  const role = roles(theme);
  const ghost = variant === "row" || variant === "close";
  const glyph = busy ? (
    <ActivityIndicator size={iconSize} accessibilityLabel={busyLabel} color={role.muted} />
  ) : (
    <Icon name={icon} size={iconSize} color={role.muted} />
  );
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      aria-busy={busy}
      disabled={disabled}
      onPress={onPress}
      hitSlop={variant === "header" ? 6 : variant === "account" ? 8 : undefined}
      onHoverIn={ghost ? () => setHovered(true) : undefined}
      onHoverOut={ghost ? () => setHovered(false) : undefined}
      style={{
        ...frame,
        backgroundColor: hovered && !disabled ? role.highlight : "transparent",
        opacity: disabled && !busy ? (ghost ? 0.64 : 0.5) : 1,
      }}
    >
      {variant === "header" ? (
        <View style={{ ...centered, width: iconSize, height: iconSize }}>{glyph}</View>
      ) : glyph}
    </Pressable>
  );
}
