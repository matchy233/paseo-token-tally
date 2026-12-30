import type { PluginTheme } from "@getpaseo/plugin";
import { Icon } from "@getpaseo/plugin/client/ui";
import { ActivityIndicator, Pressable, View } from "react-native";
import { ICON, RADIUS, roles, space } from "./scale.js";
import { CENTERED_STATE, useHover } from "./ui.js";

/** `ghost` buttons light up under the pointer; `faded` is the opacity while disabled. */
const VARIANTS = {
  row: {
    size: space(6),
    icon: ICON["3.5"],
    ghost: true,
    faded: 0.64,
    hitSlop: 0,
    style: { borderRadius: RADIUS.lg },
  },
  close: {
    size: space(8),
    icon: ICON["4"],
    ghost: true,
    faded: 0.64,
    hitSlop: 0,
    style: { position: "absolute", top: space(2), right: space(2), borderRadius: RADIUS.lg },
  },
  month: {
    size: space(7),
    icon: ICON["4"],
    ghost: true,
    faded: 0.4,
    hitSlop: 4,
    style: { borderRadius: RADIUS.md },
  },
  header: {
    size: space(7),
    icon: ICON["4"],
    ghost: false,
    faded: 0.5,
    hitSlop: 6,
    style: { flexShrink: 0, borderRadius: RADIUS.md },
  },
  account: { size: space(5), icon: ICON["3.5"], ghost: false, faded: 0.5, hitSlop: 8, style: {} },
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
  const { size, icon: iconSize, ghost, faded, hitSlop, style } = VARIANTS[variant];
  const frame = { ...CENTERED_STATE, width: size, height: size, ...style };
  if (!onPress) return <View aria-hidden pointerEvents="none" style={frame} />;
  const role = roles(theme);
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
        backgroundColor: ghost && hovered && !disabled ? role.highlight : "transparent",
        opacity: disabled && !busy ? faded : 1,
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
