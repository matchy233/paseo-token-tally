import type { PluginTheme } from "@getpaseo/plugin";
import type { PluginSurfaceProps } from "@getpaseo/plugin/client";
import { useSettings } from "@getpaseo/plugin/client";
import {
  SettingsAction,
  SettingsCard,
  SettingsRow,
  SettingsSection,
  TextInput,
} from "@getpaseo/plugin/client/ui";
import { useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { Text, View } from "react-native";
import {
  displaySourceUrl,
  sourceLabel,
  type UsageSourceConfig,
  UsageSourcesSettings,
  usageSourcesSettings,
} from "../shared/usageSourcesSettings.js";
import { RADIUS, space, TEXT } from "./scale.js";
import { Button } from "./SettingsControls.js";
import { Segmented } from "./ui.js";

const INFO =
  "Connect CLIProxyAPI hubs to pool Codex, Claude, and Grok accounts in Limits (including Codex " +
  "reset credits), or HTTP quota sources returning version 1 accounts and windows. Sources live " +
  "on this machine and their keys stay in this host's plugin settings.";

const KIND_OPTIONS = [
  { value: "cliproxy", label: "CLIProxyAPI hub" },
  { value: "http", label: "HTTP quota source" },
] as const;

type Draft = {
  readonly id: string;
  readonly kind: "cliproxy" | "http";
  readonly label: string;
  readonly url: string;
  readonly managementKey: string;
  readonly enabled: boolean;
};

function draftOf(source: UsageSourceConfig): Draft {
  return {
    id: source.id,
    kind: source.kind,
    label: source.label,
    url: source.url,
    managementKey: source.managementKey,
    enabled: source.enabled,
  };
}

function emptyDraft(kind: "cliproxy" | "http"): Draft {
  return {
    id: "",
    kind,
    label: "",
    url: "",
    managementKey: "",
    enabled: true,
  };
}

function Field({
  theme,
  label,
  value,
  placeholder,
  onChangeText,
  secure = false,
}: {
  readonly theme: PluginTheme;
  readonly label: string;
  readonly value: string;
  readonly placeholder: string;
  readonly onChangeText: (value: string) => void;
  readonly secure?: boolean;
}) {
  return (
    <View style={{ gap: space(1) }}>
      <Text style={{ color: theme.colors.foregroundMuted, ...TEXT.xs }}>{label}</Text>
      <TextInput
        accessibilityLabel={label}
        value={value}
        placeholder={placeholder}
        secureTextEntry={secure}
        onChangeText={onChangeText}
        style={{
          ...TEXT.sm,
          color: theme.colors.foreground,
          height: space(8),
          paddingHorizontal: space(2.5),
          borderRadius: RADIUS.lg,
          borderWidth: 1,
          borderColor: theme.colors.border,
          backgroundColor: theme.colors.surface0,
        }}
      />
    </View>
  );
}

function errorText(error: unknown): string {
  if (error && typeof error === "object" && "issues" in error) {
    const issues = (error as { issues?: { message?: string }[] }).issues;
    if (issues?.[0]?.message) return issues[0].message;
  }
  return error instanceof Error ? error.message : String(error);
}

export function UsageSourcesSettingsScreen({ theme }: PluginSurfaceProps) {
  const settings = useSettings(usageSourcesSettings);
  const queryClient = useQueryClient();
  const [editing, setEditing] = useState<string | "new" | null>(null);
  const [draft, setDraft] = useState<Draft>(() => emptyDraft("cliproxy"));
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const saving = busy || settings.saving;
  const beginSave = () => {
    if (pending.current) return false;
    pending.current = true;
    setBusy(true);
    return true;
  };
  const endSave = () => {
    pending.current = false;
    setBusy(false);
  };

  if (settings.status !== "ready") {
    if (settings.status === "loading") {
      return (
        <SettingsSection title="Usage providers" info={INFO}>
          <SettingsCard>
            <SettingsAction
              label="Usage providers"
              hint="Loading…"
              actionLabel="Reload"
              disabled
              onPress={() => void settings.reload()}
            />
          </SettingsCard>
        </SettingsSection>
      );
    }
    return (
      <SettingsSection title="Usage providers" info={INFO}>
        <SettingsCard>
          <SettingsAction
            label="Usage providers"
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

  const sources = settings.values.sources;
  const begin = (next: Draft, key: string | "new") => {
    setDraft(next);
    setEditing(key);
    setError(null);
  };
  const save = () => {
    if (!beginSave()) return;
    const candidate: UsageSourceConfig = {
      id: draft.id.trim(),
      kind: draft.kind,
      label: draft.label.trim(),
      url: draft.url.trim(),
      managementKey: draft.managementKey,
      enabled: draft.enabled,
    };
    const nextSources =
      editing === "new" || editing === null
        ? [...sources, candidate]
        : sources.map((source) => (source.id === editing ? candidate : source));
    let parsed;
    try {
      parsed = UsageSourcesSettings.parse({ sources: nextSources });
    } catch (parseError) {
      setError(errorText(parseError));
      endSave();
      return;
    }
    setError(null);
    void settings
      .save(parsed, settings.revision)
      .then((ok) => {
        if (!ok) return;
        setEditing(null);
        void queryClient.invalidateQueries({ queryKey: ["usage-reports"] });
      })
      .finally(endSave);
  };
  const remove = (id: string) => {
    if (!beginSave()) return;
    const parsed = UsageSourcesSettings.parse({
      sources: sources.filter((source) => source.id !== id),
    });
    void settings
      .save(parsed, settings.revision)
      .then((ok) => {
        if (!ok) return;
        if (editing === id) setEditing(null);
        void queryClient.invalidateQueries({ queryKey: ["usage-reports"] });
      })
      .finally(endSave);
  };
  const toggle = (source: UsageSourceConfig) => {
    if (!beginSave()) return;
    const parsed = UsageSourcesSettings.parse({
      sources: sources.map((entry) =>
        entry.id === source.id ? { ...entry, enabled: !entry.enabled } : entry,
      ),
    });
    void settings
      .save(parsed, settings.revision)
      .then((ok) => {
        if (ok) void queryClient.invalidateQueries({ queryKey: ["usage-reports"] });
      })
      .finally(endSave);
  };

  return (
    <SettingsSection title="Usage providers" info={INFO}>
      <SettingsCard>
        {sources.length === 0 ? (
          <SettingsRow label="No usage providers configured." hint="Add a hub or HTTP quota source below." />
        ) : (
          sources.map((source) => (
            <SettingsRow
              key={source.id}
              label={sourceLabel(source.id, source)}
              hint={`${source.kind === "cliproxy" ? "CLIProxyAPI hub" : "HTTP quota source"} · ${displaySourceUrl(source.url)}${source.enabled ? "" : " · Disabled"}`}
            >
              <View style={{ flexDirection: "row", flexWrap: "wrap", gap: space(2) }}>
                <Button
                  theme={theme}
                  label={editing === source.id ? "Close" : "Edit"}
                  variant="ghost"
                  disabled={saving}
                  onPress={() => (editing === source.id ? setEditing(null) : begin(draftOf(source), source.id))}
                />
                <Button
                  theme={theme}
                  label={source.enabled ? "Disable" : "Enable"}
                  variant="ghost"
                  disabled={saving}
                  onPress={() => toggle(source)}
                />
                <Button
                  theme={theme}
                  label="Remove"
                  variant="ghost"
                  disabled={saving}
                  onPress={() => remove(source.id)}
                />
              </View>
            </SettingsRow>
          ))
        )}
      </SettingsCard>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: space(2), paddingTop: space(2) }}>
        <Button
          theme={theme}
          label="Add hub"
          disabled={saving}
          onPress={() => begin(emptyDraft("cliproxy"), "new")}
        />
        <Button
          theme={theme}
          label="Add HTTP source"
          disabled={saving}
          onPress={() => begin(emptyDraft("http"), "new")}
        />
      </View>
      {editing !== null ? (
        <SettingsCard>
          <View style={{ gap: space(3), paddingVertical: space(2) }}>
            <Text style={{ color: theme.colors.foreground, ...TEXT.sm, fontWeight: "500" }}>
              {editing === "new" ? `New ${draft.kind === "cliproxy" ? "hub" : "HTTP source"}` : `Edit ${draft.id}`}
            </Text>
            <Segmented
              theme={theme}
              label="Usage provider kind"
              options={KIND_OPTIONS}
              value={draft.kind}
              onChange={(kind) => setDraft((current) => ({ ...current, kind }))}
            />
            {editing === "new" ? (
              <Field
                theme={theme}
                label="Source ID"
                value={draft.id}
                placeholder="work-hub (lowercase letters, numbers, hyphens)"
                onChangeText={(id) => setDraft((current) => ({ ...current, id }))}
              />
            ) : null}
            <Field
              theme={theme}
              label="Label"
              value={draft.label}
              placeholder="Optional display name"
              onChangeText={(label) => setDraft((current) => ({ ...current, label }))}
            />
            <Field
              theme={theme}
              label="URL"
              value={draft.url}
              placeholder={
                draft.kind === "cliproxy" ? "http://127.0.0.1:8317" : "https://example.com/usage.json"
              }
              onChangeText={(url) => setDraft((current) => ({ ...current, url }))}
            />
            <Field
              theme={theme}
              label={draft.kind === "cliproxy" ? "Management key" : "Bearer token"}
              value={draft.managementKey}
              placeholder={draft.kind === "cliproxy" ? "Optional management key" : "Optional bearer token"}
              secure
              onChangeText={(managementKey) => setDraft((current) => ({ ...current, managementKey }))}
            />
            <View style={{ flexDirection: "row", alignItems: "center", gap: space(2) }}>
              <Button
                theme={theme}
                label={draft.enabled ? "Enabled" : "Disabled"}
                variant="ghost"
                disabled={saving}
                onPress={() => setDraft((current) => ({ ...current, enabled: !current.enabled }))}
              />
              <Button
                theme={theme}
                label={saving ? "Saving…" : "Save source"}
                disabled={saving}
                onPress={save}
              />
              <Button
                theme={theme}
                label="Cancel"
                variant="ghost"
                disabled={saving}
                onPress={() => {
                  setEditing(null);
                  setError(null);
                }}
              />
            </View>
            {error || settings.saveError ? (
              <Text style={{ color: theme.colors.statusDanger, ...TEXT.xs }}>
                {error ?? settings.saveError}
              </Text>
            ) : null}
          </View>
        </SettingsCard>
      ) : null}
      {settings.saveError && editing === null ? (
        <View style={{ paddingTop: space(2) }}>
          <Text style={{ color: theme.colors.statusDanger, ...TEXT.xs }}>
            Could not save usage providers: {settings.saveError}
          </Text>
        </View>
      ) : null}
    </SettingsSection>
  );
}
