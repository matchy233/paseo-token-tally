import type { PluginTheme } from "@getpaseo/plugin";
import { Icon } from "@getpaseo/plugin/client/ui";
import { ActivityIndicator, Pressable, View } from "react-native";
import { ICON, RADIUS, roles, space } from "./scale.js";
import { DISABLED_OPACITY } from "./style.js";
import { CENTERED_STATE, useHover } from "./ui.js";

/** T3's ghost buttons `icon-xs`, `icon`, `icon-sm` and `icon-micro`, and the calendar's arrows. */
const VARIANTS = {
  row: { size: space(6), icon: ICON["3.5"], hitSlop: 0, style: {} },
  close: {
    size: space(8),
    icon: ICON["4"],
    hitSlop: 0,
    style: { position: "absolute", top: space(2), right: space(2) },
  },
  header: { size: space(7), icon: ICON["3.5"], hitSlop: 6, style: {} },
  account: {
    size: space(5),
    icon: ICON["3.5"],
    hitSlop: 8,
    style: { borderRadius: RADIUS.sm },
  },
  month: {
    size: space(7),
    icon: ICON["4"],
    hitSlop: 4,
    style: { borderRadius: RADIUS.md },
  },
} as const;

export function IconButton({
  theme,
  icon,
  label,
  variant = "row",
  busy,
  busyLabel,
  disabled = busy,
  onPress,
}: {
  readonly theme: PluginTheme;
  readonly icon: string;
  readonly label: string;
  readonly variant?: keyof typeof VARIANTS;
  readonly busy?: boolean;
  readonly busyLabel?: string;
  readonly disabled?: boolean;
  readonly onPress: (() => void) | undefined;
}) {
  const [hovered, hover] = useHover();
  const { size, icon: iconSize, hitSlop, style } = VARIANTS[variant];
  const frame = { ...CENTERED_STATE, width: size, height: size, borderRadius: RADIUS.lg, ...style };
  if (!onPress) return <View aria-hidden pointerEvents="none" style={frame} />;
  const role = roles(theme);
  const unavailable = variant === "month" ? 0.4 : DISABLED_OPACITY;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      aria-busy={busy}
      disabled={disabled}
      onPress={onPress}
      {...hover}
      hitSlop={hitSlop}
      style={{
        ...frame,
        backgroundColor: hovered && !disabled ? role.highlight : "transparent",
        opacity: disabled && !busy ? unavailable : 1,
      }}
    >
      {busy ? (
        <ActivityIndicator
          size={iconSize}
          accessibilityLabel={busyLabel}
          color={role.muted}
          style={{ width: iconSize, height: iconSize }}
        />
      ) : (
        <Icon name={icon} size={iconSize} color={role.muted} />
      )}
    </Pressable>
  );
}
