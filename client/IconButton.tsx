import type { PluginTheme } from "@getpaseo/plugin";
import { Icon } from "@getpaseo/plugin/client/ui";
import { ActivityIndicator, Pressable, View } from "react-native";
import { ICON_BUTTON, roles, space } from "./scale.js";
import { DISABLED_OPACITY, NOT_OFFERED_OPACITY } from "./style.js";
import { CENTERED_STATE, useHover } from "./ui.js";

const HIT_SLOP = { close: 0, header: 6, row: 0, inline: 8, month: 4 } as const;
const IN_CORNER = { position: "absolute", top: space(2), right: space(2) } as const;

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
  readonly variant?: keyof typeof ICON_BUTTON;
  readonly busy?: boolean;
  readonly busyLabel?: string;
  readonly disabled?: boolean;
  readonly onPress: (() => void) | undefined;
}) {
  const [hovered, hover] = useHover();
  const { size, icon: iconSize, borderRadius } = ICON_BUTTON[variant];
  const frame = {
    ...CENTERED_STATE,
    width: size,
    height: size,
    borderRadius,
    ...(variant === "close" && IN_CORNER),
  };
  if (!onPress) return <View aria-hidden pointerEvents="none" style={frame} />;
  const role = roles(theme);
  const unavailable = variant === "month" ? NOT_OFFERED_OPACITY : DISABLED_OPACITY;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      aria-busy={busy}
      disabled={disabled}
      onPress={onPress}
      {...hover}
      hitSlop={HIT_SLOP[variant]}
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
