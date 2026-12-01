import type { PluginTheme } from "@getpaseo/plugin";
import { useState } from "react";
import { Pressable, Text, View } from "react-native";
import {
  type InvalidMachine,
  type MachineWrite,
  resetMachine,
  resetResultText,
  type SettingsApi,
} from "./settingsApi.js";
import { textStyles } from "./ui.js";

export function TextButton({
  theme,
  label,
  onPress,
  disabled = false,
  primary = false,
  accessibilityLabel,
}: {
  readonly theme: PluginTheme;
  readonly label: string;
  readonly onPress: () => void;
  readonly disabled?: boolean;
  readonly primary?: boolean;
  readonly accessibilityLabel?: string;
}) {
  const { colors } = theme;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? label}
      disabled={disabled}
      onPress={onPress}
      hitSlop={4}
      style={{
        paddingHorizontal: primary ? 14 : 8,
        paddingVertical: primary ? 7 : 4,
        borderRadius: 6,
        backgroundColor: primary ? colors.accent : "transparent",
        opacity: disabled ? 0.5 : 1,
      }}
    >
      <Text
        style={{
          fontSize: 13,
          lineHeight: 18,
          fontWeight: "500",
          color: primary ? colors.accentForeground : colors.foreground,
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
      <View style={{ gap: 2 }}>
        <View style={{ flexDirection: "row" }}>
          <TextButton
            theme={theme}
            label={label}
            disabled={disabled}
            onPress={() => {
              setFailure(null);
              setStep("confirm");
            }}
          />
        </View>
        {failure ? (
          <Text style={[text.label, { color: theme.colors.statusDanger }]}>
            {resetResultText(failure)}
          </Text>
        ) : null}
      </View>
    );
  }
  return (
    <View accessibilityLiveRegion="polite" style={{ gap: 4 }}>
      <Text style={text.label}>{step === "pending" ? resetResultText(null) : warning}</Text>
      <View style={{ flexDirection: "row", gap: 8 }}>
        <TextButton
          theme={theme}
          label="Cancel"
          disabled={step === "pending"}
          onPress={() => setStep("idle")}
        />
        <TextButton
          theme={theme}
          label="Reset"
          primary
          accessibilityLabel={`Confirm reset on ${machine.label}`}
          disabled={step === "pending"}
          onPress={() => void reset()}
        />
      </View>
    </View>
  );
}
