import type { PluginTheme } from "@getpaseo/plugin";
import type { PluginSurfaceProps } from "@getpaseo/plugin/client";
import { useSettings } from "@getpaseo/plugin/client";
import {
  SettingsAction,
  SettingsCard,
  SettingsSection,
  TextInput,
} from "@getpaseo/plugin/client/ui";
import { useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { Text, View } from "react-native";
import {
  UsageFilterSettingsSchema,
  usageFilterSettings,
  type UsageModelFilter,
  type UsageModelSelector,
} from "../shared/usageFilterSettings.js";
import type { UsageProvider } from "../shared/usage.js";
import { PROVIDER_LABELS, PROVIDER_ORDER } from "./aggregate.js";
import { RADIUS, space, TEXT } from "./scale.js";
import { Button } from "./SettingsControls.js";
import { SelectMenu } from "./ui.js";

type DraftRule = { readonly provider: UsageProvider | "any"; readonly model: string };
type Draft = { readonly include: readonly DraftRule[]; readonly exclude: readonly DraftRule[] };

const INFO =
  "Include and exclude rules match original model IDs before aliases (Map to) apply. With no " +
  "include rules every model is kept; exclude rules always win over include rules.";

function rulesFrom(selectors: readonly UsageModelSelector[] | undefined): DraftRule[] {
  return (selectors ?? []).map((selector) => ({
    provider: selector.provider ?? "any",
    model: selector.model,
  }));
}

function toSelectors(rules: readonly DraftRule[]): UsageModelSelector[] {
  return rules.map((rule) => ({
    ...(rule.provider === "any" ? {} : { provider: rule.provider }),
    model: rule.model.trim(),
  }));
}

function RuleRow({
  theme,
  rule,
  label,
  onChange,
  onRemove,
}: {
  readonly theme: PluginTheme;
  readonly rule: DraftRule;
  readonly label: string;
  readonly onChange: (rule: DraftRule) => void;
  readonly onRemove: () => void;
}) {
  const options = [
    { value: "any", label: "Any provider" },
    ...PROVIDER_ORDER.map((provider) => ({
      value: provider,
      label: PROVIDER_LABELS[provider],
    })),
  ] as const;
  return (
    <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: space(2) }}>
      <SelectMenu
        theme={theme}
        label={`${label} provider`}
        options={options}
        value={rule.provider}
        onChange={(provider) => onChange({ ...rule, provider: provider as UsageProvider | "any" })}
        align="start"
      />
      <TextInput
        accessibilityLabel={`${label} model`}
        placeholder="Model ID"
        value={rule.model}
        onChangeText={(model) => onChange({ ...rule, model })}
        style={{
          ...TEXT.sm,
          color: theme.colors.foreground,
          minWidth: 180,
          flexGrow: 1,
          height: space(8),
          paddingHorizontal: space(2.5),
          borderRadius: RADIUS.lg,
          borderWidth: 1,
          borderColor: theme.colors.border,
          backgroundColor: theme.colors.surface0,
        }}
      />
      <Button theme={theme} label="Remove" variant="ghost" onPress={onRemove} />
    </View>
  );
}

function FilterEditor({
  theme,
  initial,
  onSave,
  saving,
  saveError,
}: {
  readonly theme: PluginTheme;
  readonly initial: UsageModelFilter;
  readonly onSave: (filter: UsageModelFilter) => Promise<boolean>;
  readonly saving: boolean;
  readonly saveError: string | null;
}) {
  const [draft, setDraft] = useState<Draft>(() => ({
    include: rulesFrom(initial.include),
    exclude: rulesFrom(initial.exclude),
  }));
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const update = (kind: "include" | "exclude", rules: readonly DraftRule[]) => {
    setSaved(false);
    setError(null);
    setDraft((current) => ({ ...current, [kind]: rules }));
  };
  const save = async () => {
    if (pending.current) return;
    const all = [...draft.include, ...draft.exclude];
    if (all.some((rule) => rule.model.trim().length === 0)) {
      setError("Every rule needs a model ID.");
      return;
    }
    const include = toSelectors(draft.include);
    const exclude = toSelectors(draft.exclude);
    const filter: UsageModelFilter = {
      ...(include.length > 0 ? { include } : {}),
      ...(exclude.length > 0 ? { exclude } : {}),
    };
    setError(null);
    setSaved(false);
    pending.current = true;
    setBusy(true);
    try {
      const ok = await onSave(filter);
      if (ok) setSaved(true);
    } finally {
      pending.current = false;
      setBusy(false);
    }
  };
  const add = (kind: "include" | "exclude") =>
    update(kind, [...draft[kind], { provider: "any", model: "" }]);
  return (
    <SettingsSection title="Model filter" info={INFO}>
      <SettingsCard>
        {(["include", "exclude"] as const).map((kind) => (
          <View key={kind} style={{ gap: space(2), paddingVertical: space(2) }}>
            <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
              <Text style={{ color: theme.colors.foreground, ...TEXT.sm, fontWeight: "500" }}>
                {kind === "include" ? "Include models" : "Exclude models"}
              </Text>
              <Button
                theme={theme}
                label={kind === "include" ? "Add include" : "Add exclude"}
                variant="ghost"
                onPress={() => add(kind)}
              />
            </View>
            {draft[kind].length === 0 ? (
              <Text style={{ color: theme.colors.foregroundMuted, ...TEXT.xs }}>
                {kind === "include" ? "All models are kept." : "No models are excluded."}
              </Text>
            ) : (
              draft[kind].map((rule, index) => (
                <RuleRow
                  key={`${kind}:${index}`}
                  theme={theme}
                  rule={rule}
                  label={kind === "include" ? `Include rule ${index + 1}` : `Exclude rule ${index + 1}`}
                  onChange={(next) =>
                    update(
                      kind,
                      draft[kind].map((entry, at) => (at === index ? next : entry)),
                    )
                  }
                  onRemove={() =>
                    update(
                      kind,
                      draft[kind].filter((_, at) => at !== index),
                    )
                  }
                />
              ))
            )}
          </View>
        ))}
        <View style={{ flexDirection: "row", alignItems: "center", gap: space(2), paddingTop: space(2) }}>
          <Button
            theme={theme}
            label={saving || busy ? "Saving…" : "Save filter"}
            disabled={saving || busy}
            onPress={() => void save()}
          />
          {saved ? (
            <Text style={{ color: theme.colors.foregroundMuted, ...TEXT.xs }}>Saved.</Text>
          ) : null}
          {error || saveError ? (
            <Text style={{ color: theme.colors.statusDanger, ...TEXT.xs }}>
              {error ?? saveError}
            </Text>
          ) : null}
        </View>
      </SettingsCard>
    </SettingsSection>
  );
}

export function UsageFilterSettingsScreen({ theme }: PluginSurfaceProps) {
  const settings = useSettings(usageFilterSettings);
  const queryClient = useQueryClient();
  if (settings.status === "ready") {
    return (
      <FilterEditor
        theme={theme}
        initial={settings.values}
        saving={settings.saving}
        saveError={settings.saveError}
        onSave={async (filter) => {
          const parsed = UsageFilterSettingsSchema.parse(filter);
          const ok = await settings.save(parsed, settings.revision);
          if (ok) {
            void queryClient.invalidateQueries({ queryKey: ["usage-summary"] });
            void queryClient.invalidateQueries({ queryKey: ["usage-summary-earlier"] });
          }
          return ok;
        }}
      />
    );
  }
  if (settings.status === "loading") {
    return (
      <SettingsSection title="Model filter">
        <SettingsCard>
          <SettingsAction label="Model filter" hint="Loading…" actionLabel="Reload" onPress={() => void settings.reload()} disabled />
        </SettingsCard>
      </SettingsSection>
    );
  }
  return (
    <SettingsSection title="Model filter">
      <SettingsCard>
        <SettingsAction
          label="Model filter"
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
