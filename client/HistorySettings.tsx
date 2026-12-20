import type { PluginTheme } from "@getpaseo/plugin";
import type { PluginSurfaceProps } from "@getpaseo/plugin/client";
import { SettingsCard, SettingsRow, SettingsSection, TextInput } from "@getpaseo/plugin/client/ui";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { ActivityIndicator, ScrollView, View } from "react-native";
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
import { RADIUS, space, TEXT } from "./scale.js";
import {
  type MachineWrite,
  type SettingsApi,
  type SettingsReadResult,
  writeResultText,
} from "./settingsApi.js";
import { Button, ResetInvalid } from "./SettingsControls.js";
import { Segmented, singleLineInputStyle } from "./ui.js";
import { useMachineList, usageSummaryKey } from "./useMachineUsage.js";
import { useSettingsApis } from "./useSettingsApis.js";

const KEEP_OPTIONS = [
  { value: "days", label: "Days" },
  { value: "unlimited", label: "Unlimited" },
] as const;

const HISTORY_INFO =
  "Each machine keeps the usage it has read, so totals stay right after Claude Code deletes old " +
  "transcripts (after 30 days by default). Lowering the limit deletes older history on the next " +
  "refresh; raising it does not bring deleted history back.";

function DaysForm({
  theme,
  target,
  form,
  invalid,
  disabled,
  onChange,
  onSave,
}: {
  readonly theme: PluginTheme;
  readonly target: HistoryTarget;
  readonly form: HistoryForm;
  readonly invalid: boolean;
  readonly disabled: boolean;
  readonly onChange: (form: HistoryForm) => void;
  readonly onSave: () => void;
}) {
  const { colors } = theme;
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: space(2), flexWrap: "wrap" }}>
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
          underlineColorAndroid="transparent"
          inputMode="numeric"
          onChangeText={(days) => onChange({ ...form, days })}
          onSubmitEditing={onSave}
          style={{
            ...singleLineInputStyle(TEXT.sm.fontSize, TEXT.sm.lineHeight),
            color: colors.foreground,
            width: 80,
            height: space(8),
            paddingHorizontal: space(2.5),
            borderRadius: RADIUS.lg,
            borderWidth: 1,
            borderColor: invalid ? colors.statusDanger : colors.border,
            backgroundColor: colors.surface0,
          }}
        />
      )}
      <Button
        theme={theme}
        label="Save"
        accessibilityLabel={`Save history on ${target.label}`}
        disabled={disabled}
        onPress={onSave}
      />
    </View>
  );
}

interface MachineProps {
  readonly theme: PluginTheme;
  readonly target: HistoryTarget;
  readonly api: SettingsApi<HistorySettings>;
  readonly onSaved: (serverId: string) => void;
}

function historyRowStatus(
  stored: HistorySettings,
  result: MachineWrite | null | undefined,
  error: string | null,
) {
  const keeps = `Keeps ${retentionText(stored.retentionDays).toLowerCase()}`;
  const writeFailed = result !== undefined && result !== null && result.status !== "saved";
  return {
    hint:
      result === null || result?.status === "saved" ? `${keeps} · ${writeResultText(result)}` : keeps,
    error: error ?? (writeFailed ? writeResultText(result) : null),
  };
}

function ReadyHistory({
  theme,
  target,
  api,
  onSaved,
  stored,
}: MachineProps & { readonly stored: HistorySettings }) {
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
  const status = historyRowStatus(stored, result, error);
  return (
    <SettingsRow label={target.label} hint={status.hint} error={status.error}>
      <DaysForm
        theme={theme}
        target={target}
        form={form}
        invalid={error !== null}
        disabled={result === null}
        onChange={(next) => {
          setTyped(next);
          setError(null);
          setResult(undefined);
        }}
        onSave={() => void save()}
      />
    </SettingsRow>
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
  return (
    <SettingsRow
      label={target.label}
      error={
        answer.status === "error"
          ? `Could not read the setting · ${answer.error}`
          : `Stored setting is invalid · ${answer.error}`
      }
    >
      {answer.status === "invalid" ? (
        <ResetInvalid
          theme={theme}
          machine={{ serverId: target.serverId, label: target.label, revision: answer.revision }}
          label={`Reset history on ${target.label}`}
          warning={`This puts ${target.label} back to the default of ${DEFAULT_RETENTION_DAYS} days.`}
          api={api}
          disabled={false}
          onReset={onSaved}
        />
      ) : null}
    </SettingsRow>
  );
}

function MachineHistory(props: MachineProps) {
  const { theme, target, api } = props;
  const read = useQuery({
    queryKey: historySettingsKey(target.serverId),
    queryFn: () => api.read(),
    enabled: target.unavailable === null,
    staleTime: 0,
  });
  if (target.unavailable !== null) {
    return <SettingsRow label={target.label} hint={target.unavailable} />;
  }
  const answer = read.data;
  if (answer === undefined) {
    return (
      <SettingsRow label={target.label}>
        <ActivityIndicator size="small" color={theme.colors.foregroundMuted} />
      </SettingsRow>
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
    <SettingsSection title="Usage history" info={HISTORY_INFO}>
      <SettingsCard>
        {reachable.length === 0 ? (
          <SettingsRow label="No machine here can change its history setting." />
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
      </SettingsCard>
    </SettingsSection>
  );
}

export function HistorySettingsScreen({ theme, host }: PluginSurfaceProps) {
  const machines = historyTargets(useMachineList(host));
  return (
    <ScrollView>
      <HistorySettingsView theme={theme} machines={machines} localServerId={host.id} />
    </ScrollView>
  );
}
