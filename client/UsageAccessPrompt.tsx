// Ported from T3 Code's UsageAccessDialog and UsageAccessReads: the first time Usage opens, ask
// which agents' local usage may be read. Nothing is read before an answer is saved.
import type { PluginTheme } from "@getpaseo/plugin";
import type { SettingsState } from "@getpaseo/plugin/client";
import { useState } from "react";
import { ActivityIndicator, Pressable, Text, View } from "react-native";
import {
  allowedProviderSet,
  PROVIDER_ACCESS_KEYS,
  type ProviderAccess,
  UsageAccessSettings,
  usageAccessSettings,
} from "../shared/usageAccessSettings.js";
import type { UsageProvider } from "../shared/usage.js";
import { PROVIDER_LABELS, PROVIDER_ORDER } from "./aggregate.js";
import { ProviderMark } from "./providers.js";
import { RADIUS, space, TEXT, WEIGHT } from "./scale.js";
import { Button } from "./SettingsControls.js";
import { textStyles } from "./ui.js";

export const ACCESS_READS: Record<UsageProvider, string> = {
  claude: "Reads its session history.",
  codex: "Reads its session history.",
  grok: "Reads its session history.",
  cursor: "Asks Cursor for your account's usage, using the login saved on this machine.",
  opencode: "Reads its local usage database.",
  antigravity: "Reads its local conversation history.",
  pi: "Reads its session history.",
  muse: "Reads its session history.",
  copilot: "Reads GitHub Copilot CLI session history.",
  omp: "Reads its session history.",
  kilo: "Reads its local usage database.",
  hermes: "Reads its local session usage database.",
  lmstudio: "Reads local server logs for local chat usage.",
};

function AccessRow({
  theme,
  provider,
  checked,
  disabled,
  onToggle,
}: {
  readonly theme: PluginTheme;
  readonly provider: UsageProvider;
  readonly checked: boolean;
  readonly disabled: boolean;
  readonly onToggle: (checked: boolean) => void;
}) {
  const { colors } = theme;
  return (
    <Pressable
      accessibilityRole="switch"
      accessibilityLabel={PROVIDER_LABELS[provider]}
      accessibilityState={{ checked, disabled }}
      disabled={disabled}
      onPress={() => onToggle(!checked)}
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: space(2.5),
        paddingHorizontal: space(3),
        paddingVertical: space(2.5),
        borderRadius: RADIUS.lg,
        borderWidth: 1,
        borderColor: colors.border,
        backgroundColor: colors.surface1,
        opacity: disabled ? 0.6 : 1,
      }}
    >
      <View style={{ width: 20, height: 20, alignItems: "center", justifyContent: "center" }}>
        <ProviderMark provider={provider} size={16} theme={theme} />
      </View>
      <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
        <Text
          style={{
            color: colors.foreground,
            ...TEXT.sm,
            fontWeight: WEIGHT.medium,
          }}
        >
          {PROVIDER_LABELS[provider]}
        </Text>
        <Text style={textStyles(theme).label}>{ACCESS_READS[provider]}</Text>
      </View>
      <View
        style={{
          width: 28,
          height: 16,
          borderRadius: 8,
          backgroundColor: checked ? colors.accent : colors.surface2,
          justifyContent: "center",
          paddingHorizontal: 2,
          alignItems: checked ? "flex-end" : "flex-start",
        }}
      >
        <View
          style={{
            width: 12,
            height: 12,
            borderRadius: 6,
            backgroundColor: checked ? colors.accentForeground : colors.foregroundMuted,
          }}
        />
      </View>
    </Pressable>
  );
}

function AccessIntro({ theme }: { readonly theme: PluginTheme }) {
  const { colors } = theme;
  return (
    <View style={{ gap: space(1) }}>
      <Text
        accessibilityRole="header"
        style={{
          color: colors.foreground,
          ...TEXT.xl,
          fontWeight: WEIGHT.semibold,
        }}
      >
        Show agent usage?
      </Text>
      <Text style={textStyles(theme).muted}>
        Token Tally reads these from each agent on this machine. Pick which agents to allow.
      </Text>
    </View>
  );
}

function UsageAccessPrompt({
  theme,
  settings,
}: {
  readonly theme: PluginTheme;
  readonly settings: Extract<SettingsState<typeof UsageAccessSettings>, { status: "ready" }>;
}) {
  const [allowed, setAllowed] = useState<ProviderAccess>(() => ({
    codex: true,
    claude: true,
    grok: true,
    cursor: true,
    opencode: true,
    antigravity: true,
    pi: true,
    muse: true,
    copilot: true,
    omp: true,
    kilo: true,
    hermes: true,
    lmstudio: true,
  }));
  const [error, setError] = useState<string | null>(null);
  const selected = allowedProviderSet({ allowed }).size;
  const save = async (allowSelected: boolean) => {
    setError(null);
    const next = Object.fromEntries(
      PROVIDER_ACCESS_KEYS.map((provider) => [provider, allowSelected && allowed[provider]]),
    ) as ProviderAccess;
    const ok = await settings.save(
      { ...settings.values, answered: true, allowed: next },
      settings.revision,
    );
    if (!ok) setError(settings.saveError ?? "Couldn't save usage access.");
  };
  const disabled = settings.saving;
  return (
    <View style={{ gap: space(5) }}>
      <AccessIntro theme={theme} />
      <View style={{ gap: space(2) }}>
        {PROVIDER_ORDER.map((provider) => (
          <AccessRow
            key={provider}
            theme={theme}
            provider={provider}
            checked={allowed[provider]}
            disabled={disabled}
            onToggle={(checked) => {
              setError(null);
              setAllowed((current) => ({ ...current, [provider]: checked }));
            }}
          />
        ))}
      </View>
      {error ? (
        <Text accessibilityLiveRegion="polite" style={{ color: theme.colors.statusDanger, ...TEXT.sm }}>
          {error}
        </Text>
      ) : null}
      <View style={{ flexDirection: "row", justifyContent: "flex-end", gap: space(2) }}>
        <Button
          theme={theme}
          label="Don't allow"
          variant="ghost"
          disabled={disabled}
          onPress={() => void save(false)}
        />
        <Button
          theme={theme}
          label={settings.saving ? "Saving…" : "Allow"}
          disabled={disabled || selected === 0}
          onPress={() => void save(true)}
        />
      </View>
    </View>
  );
}

/** Loading, error, invalid, or the first-open question; nothing is read until it is answered. */
export function UsageAccessGate({
  theme,
  settings,
}: {
  readonly theme: PluginTheme;
  readonly settings: SettingsState<typeof UsageAccessSettings>;
}) {
  if (settings.status === "ready") return <UsageAccessPrompt theme={theme} settings={settings} />;
  const text = textStyles(theme);
  if (settings.status === "loading") {
    return (
      <View style={{ paddingVertical: space(16), alignItems: "center", gap: space(2) }}>
        <ActivityIndicator color={theme.colors.foregroundMuted} />
        <Text style={text.muted}>Loading usage access…</Text>
      </View>
    );
  }
  return (
    <View style={{ gap: space(4), paddingVertical: space(8) }}>
      <AccessIntro theme={theme} />
      <Text style={[text.muted, settings.status === "invalid" ? { color: theme.colors.statusDanger } : null]}>
        {settings.status === "invalid"
          ? `Stored usage access settings are invalid: ${settings.error}`
          : `Couldn't read usage access settings: ${settings.error}`}
      </Text>
      <View style={{ flexDirection: "row", gap: space(2) }}>
        {settings.status === "invalid" ? (
          <Button
            theme={theme}
            label="Reset"
            disabled={settings.saving}
            onPress={() => void settings.reset()}
          />
        ) : (
          <Button
            theme={theme}
            label="Retry"
            disabled={settings.saving}
            onPress={() => void settings.reload()}
          />
        )}
      </View>
    </View>
  );
}
