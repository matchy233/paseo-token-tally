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
import { useT } from "./messages.js";
import { RADIUS, space, TEXT } from "./scale.js";
import type { Translate } from "./translations.js";
import {
  type MachineWrite,
  type SettingsApi,
  type SettingsReadResult,
  writeResultText,
} from "./settingsApi.js";
import { Button, ResetInvalid } from "./SettingsControls.js";
import { Segmented } from "./ui.js";
import { useMachineList, usageSummaryKey } from "./useMachineUsage.js";
import { useSettingsApis } from "./useSettingsApis.js";

const KEEP_VALUES = ["days", "unlimited"] as const;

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
  const { t } = useT();
  const { colors } = theme;
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: space(2), flexWrap: "wrap" }}>
      <Segmented
        theme={theme}
        label={t("history.keepOn", { machine: target.label })}
        options={KEEP_VALUES.map((value) => ({
          value,
          label: value === "days" ? t("history.days") : t("history.unlimited"),
        }))}
        value={form.unlimited ? "unlimited" : "days"}
        onChange={(keep) => onChange({ ...form, unlimited: keep === "unlimited" })}
      />
      {form.unlimited ? null : (
        <TextInput
          accessibilityLabel={t("history.daysOn", { machine: target.label })}
          value={form.days}
          inputMode="numeric"
          onChangeText={(days) => onChange({ ...form, days })}
          onSubmitEditing={onSave}
          style={{
            ...TEXT.sm,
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
        label={t("common.save")}
        accessibilityLabel={t("history.saveOn", { machine: target.label })}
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
  t: Translate,
) {
  const keeps =
    stored.retentionDays === null
      ? t("history.keepsUnlimited")
      : t("history.keepsFor", { retention: retentionText(stored.retentionDays, t) });
  const writeFailed = result !== undefined && result !== null && result.status !== "saved";
  return {
    hint:
      result === null || result?.status === "saved"
        ? `${keeps} · ${writeResultText(result, t)}`
        : keeps,
    error: error ?? (writeFailed ? writeResultText(result, t) : null),
  };
}

function ReadyHistory({
  theme,
  target,
  api,
  onSaved,
  stored,
}: MachineProps & { readonly stored: HistorySettings }) {
  const { t } = useT();
  // Until the user edits, the form follows the stored value.
  const [typed, setTyped] = useState<HistoryForm | null>(null);
  const [error, setError] = useState<string | null>(null);
  // undefined: nothing saved yet; null: a save is running.
  const [result, setResult] = useState<MachineWrite | null | undefined>(undefined);
  const form = typed ?? historyForm(stored);
  const save = async () => {
    const parsed = parseHistoryForm(form, t);
    if (!parsed.ok) {
      setError(parsed.error);
      return;
    }
    setResult(null);
    const written = await saveHistory(api, parsed.values, t);
    setResult(written);
    if (written.status === "saved") setTyped(null);
    onSaved(target.serverId);
  };
  const status = historyRowStatus(stored, result, error, t);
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
  const { t } = useT();
  return (
    <SettingsRow
      label={target.label}
      error={
        answer.status === "error"
          ? t("history.couldNotRead", { error: answer.error })
          : t("history.invalidSetting", { error: answer.error })
      }
    >
      {answer.status === "invalid" ? (
        <ResetInvalid
          theme={theme}
          machine={{ serverId: target.serverId, label: target.label, revision: answer.revision }}
          label={t("history.resetOn", { machine: target.label })}
          warning={t("history.resetWarning", {
            machine: target.label,
            days: DEFAULT_RETENTION_DAYS,
          })}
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
  const { t } = useT();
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
    <SettingsSection title={t("history.title")} info={t("history.info")}>
      <SettingsCard>
        {reachable.length === 0 ? (
          <SettingsRow label={t("history.noMachine")} />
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
