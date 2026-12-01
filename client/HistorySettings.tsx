import type { PluginTheme } from "@getpaseo/plugin";
import type { PluginSurfaceProps } from "@getpaseo/plugin/client";
import { TextInput } from "@getpaseo/plugin/client/ui";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { ActivityIndicator, ScrollView, Text, View } from "react-native";
import {
  DEFAULT_RETENTION_DAYS,
  HistorySettings,
  historySettingsRpc,
} from "../shared/historySettings.js";
import {
  type HistoryForm,
  historyForm,
  historySettingsKey,
  type HistoryTarget,
  historyTargets,
  parseHistoryForm,
  retentionText,
  saveHistory,
} from "./historyEditor.js";
import {
  type MachineWrite,
  type SettingsApi,
  type SettingsReadResult,
  writeResultText,
} from "./settingsApi.js";
import { ResetInvalid, TextButton } from "./SettingsControls.js";
import { Section, Segmented, textStyles } from "./ui.js";
import { useMachineList, usageSummaryKey } from "./useMachineUsage.js";
import { useSettingsApis } from "./useSettingsApis.js";

const KEEP_OPTIONS = [
  { value: "days", label: "Days" },
  { value: "unlimited", label: "Unlimited" },
] as const;

function DaysForm({
  theme,
  target,
  form,
  error,
  disabled,
  onChange,
  onSave,
}: {
  readonly theme: PluginTheme;
  readonly target: HistoryTarget;
  readonly form: HistoryForm;
  readonly error: string | null;
  readonly disabled: boolean;
  readonly onChange: (form: HistoryForm) => void;
  readonly onSave: () => void;
}) {
  const { colors } = theme;
  const text = textStyles(theme);
  return (
    <View style={{ gap: 4 }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
        <Segmented
          theme={theme}
          label={`Keep history on ${target.label}`}
          options={KEEP_OPTIONS}
          value={form.unlimited ? "unlimited" : "days"}
          onChange={(keep) => onChange({ ...form, unlimited: keep === "unlimited" })}
        />
        {form.unlimited ? null : (
          <TextInput
            accessibilityLabel={`Days of history on ${target.label}`}
            value={form.days}
            inputMode="numeric"
            onChangeText={(days) => onChange({ ...form, days })}
            onSubmitEditing={onSave}
            style={{
              ...text.body,
              width: 80,
              paddingHorizontal: 10,
              paddingVertical: 4,
              borderRadius: 6,
              borderWidth: 1,
              borderColor: error ? colors.statusDanger : colors.border,
              backgroundColor: colors.surface0,
            }}
          />
        )}
        <TextButton
          theme={theme}
          label="Save"
          primary
          accessibilityLabel={`Save history on ${target.label}`}
          disabled={disabled}
          onPress={onSave}
        />
      </View>
      {error ? (
        <Text accessibilityRole="alert" style={[text.label, { color: colors.statusDanger }]}>
          {error}
        </Text>
      ) : null}
    </View>
  );
}

interface MachineProps {
  readonly theme: PluginTheme;
  readonly target: HistoryTarget;
  readonly api: SettingsApi<HistorySettings>;
  readonly onSaved: (serverId: string) => void;
}

function ReadyHistory({
  theme,
  target,
  api,
  onSaved,
  stored,
}: MachineProps & { readonly stored: HistorySettings }) {
  const text = textStyles(theme);
  // Until the user edits, the form follows the stored value.
  const [typed, setTyped] = useState<HistoryForm | null>(null);
  const [error, setError] = useState<string | null>(null);
  // undefined: nothing saved yet; null: a save is running.
  const [result, setResult] = useState<MachineWrite | null | undefined>(undefined);
  const form = typed ?? historyForm(stored);
  const save = async () => {
    const parsed = parseHistoryForm(form);
    if (!parsed.ok) {
      setError(parsed.error);
      return;
    }
    setResult(null);
    const written = await saveHistory(api, parsed.values);
    setResult(written);
    if (written.status === "saved") setTyped(null);
    onSaved(target.serverId);
  };
  return (
    <View style={{ gap: 6 }}>
      <Text style={text.body}>
        {`${target.label} · keeps ${retentionText(stored.retentionDays).toLowerCase()}`}
      </Text>
      <DaysForm
        theme={theme}
        target={target}
        form={form}
        error={error}
        disabled={result === null}
        onChange={(next) => {
          setTyped(next);
          setError(null);
          setResult(undefined);
        }}
        onSave={() => void save()}
      />
      {result !== undefined ? (
        <Text accessibilityLiveRegion="polite" style={text.label}>
          {writeResultText(result)}
        </Text>
      ) : null}
    </View>
  );
}

function UnreadHistory({
  theme,
  target,
  api,
  onSaved,
  answer,
}: MachineProps & {
  readonly answer: Exclude<SettingsReadResult<HistorySettings>, { status: "ready" }>;
}) {
  const text = textStyles(theme);
  const danger = [text.label, { color: theme.colors.statusDanger }];
  return (
    <View style={{ gap: 6 }}>
      <Text style={text.body}>{target.label}</Text>
      {answer.status === "error" ? (
        <Text style={danger}>{`Could not read the setting · ${answer.error}`}</Text>
      ) : (
        <>
          <Text style={danger}>{`Stored setting is invalid · ${answer.error}`}</Text>
          <ResetInvalid
            theme={theme}
            machine={{ serverId: target.serverId, label: target.label, revision: answer.revision }}
            label={`Reset history on ${target.label}`}
            warning={`This puts ${target.label} back to the default of ${DEFAULT_RETENTION_DAYS} days.`}
            api={api}
            disabled={false}
            onReset={onSaved}
          />
        </>
      )}
    </View>
  );
}

function MachineHistory(props: MachineProps) {
  const { theme, target, api } = props;
  const text = textStyles(theme);
  const read = useQuery({
    queryKey: historySettingsKey(target.serverId),
    queryFn: () => api.read(),
    enabled: target.unavailable === null,
    staleTime: 0,
  });
  if (target.unavailable !== null) {
    return <Text style={text.muted}>{`${target.label} · ${target.unavailable}`}</Text>;
  }
  const answer = read.data;
  if (answer === undefined) {
    return (
      <View style={{ flexDirection: "row", gap: 8, alignItems: "center" }}>
        <Text style={text.body}>{target.label}</Text>
        <ActivityIndicator size="small" />
      </View>
    );
  }
  return answer.status === "ready" ? (
    <ReadyHistory {...props} stored={answer.values} />
  ) : (
    <UnreadHistory {...props} answer={answer} />
  );
}

/** How long each machine keeps usage whose transcripts are gone, and the form to change it. */
export function HistorySettingsView({
  theme,
  machines,
  localServerId,
}: {
  readonly theme: PluginTheme;
  readonly machines: readonly HistoryTarget[];
  readonly localServerId: string;
}) {
  const text = textStyles(theme);
  const queryClient = useQueryClient();
  const apis = useSettingsApis(
    historySettingsRpc,
    HistorySettings,
    machines.map((machine) => machine.serverId),
    localServerId,
  );
  const reload = (serverId: string) => {
    void queryClient.invalidateQueries({ queryKey: historySettingsKey(serverId) });
    void queryClient.invalidateQueries({ queryKey: usageSummaryKey(serverId) });
  };
  const reachable = machines.filter((machine) => apis.has(machine.serverId));
  return (
    <View style={{ gap: 16 }}>
      <Text style={text.muted}>
        Each machine keeps the usage it has read, so totals stay right after Claude Code deletes old
        transcripts (after 30 days by default). Lowering the limit deletes older history on the next
        refresh; raising it does not bring deleted history back.
      </Text>
      {reachable.length === 0 ? (
        <Text style={text.muted}>No machine here can change its history setting.</Text>
      ) : (
        reachable.map((target) => (
          <MachineHistory
            key={target.serverId}
            theme={theme}
            target={target}
            api={apis.get(target.serverId)!}
            onSaved={reload}
          />
        ))
      )}
    </View>
  );
}

export function HistorySettingsScreen({ theme, host }: PluginSurfaceProps) {
  const machines = historyTargets(useMachineList(host));
  return (
    <ScrollView contentContainerStyle={{ padding: 16 }}>
      <Section theme={theme} title="Usage history" gap={16}>
        <HistorySettingsView theme={theme} machines={machines} localServerId={host.id} />
      </Section>
    </ScrollView>
  );
}
