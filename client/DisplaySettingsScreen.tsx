import type { PluginSurfaceProps } from "@getpaseo/plugin/client";
import { useSettings } from "@getpaseo/plugin/client";
import {
  SettingsAction,
  SettingsCard,
  SettingsSection,
  SettingsSwitch,
} from "@getpaseo/plugin/client/ui";
import { Text, View } from "react-native";
import { displaySettings } from "../shared/displaySettings.js";

const INFO =
  "Thread details usage limits mirrors T3's Settings → Appearance → Thread details item: when " +
  "on, each chat shows its provider's live usage limits above the composer.";

export function DisplaySettingsScreen({ theme }: PluginSurfaceProps) {
  const settings = useSettings(displaySettings);
  if (settings.status === "ready") {
    const values = settings.values;
    const save = (patch: Partial<typeof values>) =>
      void settings.save({ ...values, ...patch }, settings.revision);
    return (
      <SettingsSection title="Display" info={INFO}>
        <SettingsCard>
          <SettingsSwitch
            label="Usage limits in chat"
            hint="Show a compact Usage limits card at the bottom of each chat."
            value={values.threadDetailsUsageLimits}
            disabled={settings.saving}
            onValueChange={(checked) => save({ threadDetailsUsageLimits: checked })}
          />
          <SettingsSwitch
            label="Show used percentages"
            hint="Show used instead of remaining percentages on limit bars and in the chat card."
            value={values.showUsedPercentages}
            disabled={settings.saving}
            onValueChange={(checked) => save({ showUsedPercentages: checked })}
          />
        </SettingsCard>
        {settings.saveError ? (
          <View style={{ paddingHorizontal: 4, paddingTop: 8 }}>
            <Text style={{ color: theme.colors.statusDanger, fontSize: 12 }}>
              Could not save display settings: {settings.saveError}
            </Text>
          </View>
        ) : null}
      </SettingsSection>
    );
  }
  if (settings.status === "loading") {
    return (
      <SettingsSection title="Display">
        <SettingsCard>
          <SettingsAction label="Display" hint="Loading…" actionLabel="Reload" onPress={() => void settings.reload()} disabled />
        </SettingsCard>
      </SettingsSection>
    );
  }
  return (
    <SettingsSection title="Display">
      <SettingsCard>
        <SettingsAction
          label="Display"
          hint={
            settings.status === "invalid"
              ? `Stored settings are invalid: ${settings.error}`
              : `Could not read settings: ${settings.error}`
          }
          actionLabel={settings.status === "invalid" ? "Reset" : "Retry"}
          onPress={() => void (settings.status === "invalid" ? settings.reset() : settings.reload())}
        />
      </SettingsCard>
    </SettingsSection>
  );
}
