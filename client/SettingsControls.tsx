import type { PluginTheme } from "@getpaseo/plugin";
import { useState } from "react";
import { Text, View } from "react-native";
import { GAP, RADIUS, roles, TEXT } from "./scale.js";
import {
  type InvalidMachine,
  type MachineWrite,
  resetMachine,
  resetResultText,
  type SettingsApi,
} from "./settingsApi.js";
import { Button, textStyles } from "./ui.js";

export { Button };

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
      <View style={{ gap: GAP.inline }}>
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
          <Text style={[text.label, { color: roles(theme).destructive }]}>
            {resetResultText(failure)}
          </Text>
        ) : null}
      </View>
    );
  }
  return (
    <View accessibilityLiveRegion="polite" style={{ gap: GAP.inline }}>
      <Text style={text.label}>{step === "pending" ? resetResultText(null) : warning}</Text>
      <View style={{ flexDirection: "row", alignItems: "center", gap: GAP.related }}>
        <Button
          theme={theme}
          label="Cancel"
          variant="ghost"
          disabled={step === "pending"}
          onPress={() => setStep("idle")}
        />
        <Button
          theme={theme}
          label="Reset"
          variant="default"
          accessibilityLabel={`Confirm reset on ${machine.label}`}
          disabled={step === "pending"}
          onPress={() => void reset()}
        />
      </View>
    </View>
  );
}
