import type { PluginSurfaceProps } from "@getpaseo/plugin/client";
import { useSettings } from "@getpaseo/plugin/client";
import {
  SettingsAction,
  SettingsCard,
  SettingsSection,
  SettingsSwitch,
} from "@getpaseo/plugin/client/ui";
import { Text, View } from "react-native";
import { type ProviderAccess, usageAccessSettings } from "../shared/usageAccessSettings.js";
import type { UsageProvider } from "../shared/usage.js";
import { PROVIDER_LABELS, PROVIDER_ORDER } from "./aggregate.js";
import { ACCESS_READS } from "./UsageAccessPrompt.js";

const INFO =
  "Token Tally reads an agent's local history only while it is allowed here. Turning an agent " +
  "on or off also answers the first-open question; denied agents stay hidden from usage, limits, " +
  "reset credits, and configured usage providers.";

export function UsageAccessSettingsScreen({ theme }: PluginSurfaceProps) {
  const settings = useSettings(usageAccessSettings);
  if (settings.status === "ready") {
    const values = settings.values;
    const saveProvider = (provider: UsageProvider, checked: boolean) => {
      const allowed = { ...values.allowed, [provider]: checked } as ProviderAccess;
      void settings.save({ ...values, answered: true, allowed }, settings.revision);
    };
    return (
      <SettingsSection title="Usage access" info={INFO}>
        <SettingsCard>
          {PROVIDER_ORDER.map((provider) => (
            <SettingsSwitch
              key={provider}
              label={PROVIDER_LABELS[provider]}
              hint={ACCESS_READS[provider]}
              value={values.allowed[provider]}
              disabled={settings.saving}
              onValueChange={(checked) => saveProvider(provider, checked)}
            />
          ))}
        </SettingsCard>
        {settings.saveError ? (
          <View style={{ paddingHorizontal: 4, paddingTop: 8 }}>
            <Text style={{ color: theme.colors.statusDanger, fontSize: 12 }}>
              Could not save usage access: {settings.saveError}
            </Text>
          </View>
        ) : null}
      </SettingsSection>
    );
  }
  if (settings.status === "loading") {
    return (
      <SettingsSection title="Usage access">
        <SettingsCard>
          <SettingsAction label="Usage access" hint="Loading…" actionLabel="Reload" onPress={() => void settings.reload()} disabled />
        </SettingsCard>
      </SettingsSection>
    );
  }
  return (
    <SettingsSection title="Usage access">
      <SettingsCard>
        <SettingsAction
          label="Usage access"
          hint={
            settings.status === "invalid"
              ? `Stored settings are invalid: ${settings.error}`
              : `Could not read settings: ${settings.error}`
          }
          actionLabel={settings.status === "invalid" ? "Reset" : "Retry"}
          onPress={() =>
            void (settings.status === "invalid" ? settings.reset() : settings.reload())
          }
        />
      </SettingsCard>
    </SettingsSection>
  );
}
