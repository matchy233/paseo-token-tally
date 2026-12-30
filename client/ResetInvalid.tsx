import type { PluginTheme } from "@getpaseo/plugin";
import { useState } from "react";
import { Text, View } from "react-native";
import { GAP, roles } from "./scale.js";
import { resultText, type WriteResult } from "./settingsApi.js";
import { row } from "./style.js";
import { Button, textStyles } from "./ui.js";

/** Offers to put the defaults back on a machine whose stored document no longer parses. */
export function ResetInvalid({
  theme,
  machine,
  label,
  warning,
  disabled = false,
  reset,
  onReset,
}: {
  readonly theme: PluginTheme;
  readonly machine: string;
  /** Names the button, as in "Reset prices on Laptop". */
  readonly label: string;
  /** What the reset throws away, shown before the user confirms. */
  readonly warning: string;
  readonly disabled?: boolean;
  readonly reset: () => Promise<WriteResult>;
  readonly onReset: () => void;
}) {
  const text = textStyles(theme);
  const [step, setStep] = useState<"idle" | "confirm" | "pending">("idle");
  const [failure, setFailure] = useState<string | null>(null);
  const confirm = async () => {
    setStep("pending");
    const result = await reset();
    setStep("idle");
    if (result.status === "saved") onReset();
    else setFailure(resultText(result, "Not reset"));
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
        {failure === null ? null : (
          <Text style={[text.label, { color: roles(theme).destructive }]}>{failure}</Text>
        )}
      </View>
    );
  }
  const pending = step === "pending";
  return (
    <View accessibilityLiveRegion="polite" style={{ gap: GAP.inline }}>
      <Text style={text.label}>{pending ? "Resetting…" : warning}</Text>
      <View style={row(GAP.related)}>
        <Button
          theme={theme}
          label="Cancel"
          variant="ghost"
          disabled={pending}
          onPress={() => setStep("idle")}
        />
        <Button
          theme={theme}
          label="Reset"
          accessibilityLabel={`Confirm reset on ${machine}`}
          disabled={pending}
          onPress={() => void confirm()}
        />
      </View>
    </View>
  );
}
