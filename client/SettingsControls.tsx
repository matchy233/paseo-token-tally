import type { PluginTheme } from "@getpaseo/plugin";
import { useState } from "react";
import { Pressable, Text, View } from "react-native";
import { withAlpha } from "./glass.js";
import { RADIUS, roles, space, TEXT, WEIGHT } from "./scale.js";
import {
  type InvalidMachine,
  type MachineWrite,
  resetMachine,
  resetResultText,
  type SettingsApi,
} from "./settingsApi.js";
import { useT } from "./messages.js";
import { textStyles } from "./ui.js";

/** Ported from T3 Code's `Button` (`apps/web/src/components/ui/button.tsx`), default size. */
export function Button({
  theme,
  label,
  onPress,
  disabled = false,
  variant = "default",
  accessibilityLabel,
}: {
  readonly theme: PluginTheme;
  readonly label: string;
  readonly onPress: () => void;
  readonly disabled?: boolean;
  readonly variant?: "default" | "ghost";
  readonly accessibilityLabel?: string;
}) {
  const [hovered, setHovered] = useState(false);
  const { colors } = theme;
  const role = roles(theme);
  const primary = variant === "default";
  const active = hovered && !disabled;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? label}
      disabled={disabled}
      onPress={onPress}
      onHoverIn={() => setHovered(true)}
      onHoverOut={() => setHovered(false)}
      hitSlop={4}
      style={{
        height: space(8),
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "center",
        gap: space(2),
        paddingHorizontal: space(3) - 1,
        borderRadius: RADIUS.lg,
        borderWidth: 1,
        borderColor: primary ? colors.accent : "transparent",
        backgroundColor: primary
          ? active
            ? withAlpha(colors.accent, 0.9)
            : colors.accent
          : active
            ? role.highlight
            : "transparent",
        opacity: disabled ? 0.64 : 1,
      }}
    >
      <Text
        style={{
          ...TEXT.sm,
          fontWeight: WEIGHT.medium,
          color: primary ? colors.accentForeground : role.foreground,
        }}
      >
        {label}
      </Text>
    </Pressable>
  );
}

export function ResetInvalid({
  theme,
  machine,
  label,
  warning,
  api,
  disabled,
  onReset,
}: {
  readonly theme: PluginTheme;
  readonly machine: InvalidMachine;
  /** Names the button, as in "Reset prices on Laptop". */
  readonly label: string;
  /** What the reset throws away, shown before the user confirms. */
  readonly warning: string;
  readonly api: Pick<SettingsApi<unknown>, "reset">;
  readonly disabled: boolean;
  readonly onReset: (serverId: string) => void;
}) {
  const { t } = useT();
  const text = textStyles(theme);
  const [step, setStep] = useState<"idle" | "confirm" | "pending">("idle");
  const [failure, setFailure] = useState<MachineWrite | null>(null);
  const reset = async () => {
    setStep("pending");
    const result = await resetMachine(api, machine.revision);
    setStep("idle");
    if (result.status === "saved") onReset(machine.serverId);
    else setFailure(result);
  };
  if (step === "idle") {
    return (
      <View style={{ gap: space(0.5) }}>
        <View style={{ flexDirection: "row" }}>
          <Button
            theme={theme}
            label={label}
            variant="ghost"
            disabled={disabled}
            onPress={() => {
              setFailure(null);
              setStep("confirm");
            }}
          />
        </View>
        {failure ? (
          <Text style={[text.label, { color: theme.colors.statusDanger }]}>
            {resetResultText(failure, t)}
          </Text>
        ) : null}
      </View>
    );
  }
  return (
    <View accessibilityLiveRegion="polite" style={{ gap: space(1) }}>
      <Text style={text.label}>{step === "pending" ? resetResultText(null, t) : warning}</Text>
      <View style={{ flexDirection: "row", alignItems: "center", gap: space(2) }}>
        <Button
          theme={theme}
          label={t("common.cancel")}
          variant="ghost"
          disabled={step === "pending"}
          onPress={() => setStep("idle")}
        />
        <Button
          theme={theme}
          label={t("common.reset")}
          variant="default"
          accessibilityLabel={t("common.confirmReset", { machine: machine.label })}
          disabled={step === "pending"}
          onPress={() => void reset()}
        />
      </View>
    </View>
  );
}
