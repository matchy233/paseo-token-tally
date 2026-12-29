import type { PluginTheme } from "@getpaseo/plugin";
import type { PluginSurfaceProps } from "@getpaseo/plugin/client";
import { SettingsCard, SettingsRow, SettingsSection, TextInput } from "@getpaseo/plugin/client/ui";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { ActivityIndicator, ScrollView, View } from "react-native";
import { DEFAULT_RETENTION_DAYS, HistorySettings } from "../shared/historySettings.js";
import { DEFAULT_LIMITS_SETTINGS, LimitsSettings } from "../shared/limitsSettings.js";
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
  machineWrite,
  type SettingsApi,
  type SettingsReadResult,
  writeResultText,
} from "./settingsApi.js";
import { Button, ResetInvalid } from "./SettingsControls.js";
import { Segmented, singleLineInputStyle } from "./ui.js";
import { useMachineList, usageSummaryKey } from "./useMachineUsage.js";
import { useSettingsApis } from "./useSettingsApis.js";
import { useUsagePreferences } from "./useUsagePreferences.js";

const KEEP_OPTIONS = [
  { value: "days", label: "Days" },
  { value: "unlimited", label: "Unlimited" },
] as const;

export const HISTORY_INFO =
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
export function HistorySettingsCard({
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
    "history",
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
  );
}

const ON_OFF_OPTIONS = [
  { value: "on", label: "On" },
  { value: "off", label: "Off" },
] as const;

interface LimitsToggleSpec {
  readonly key: keyof LimitsSettings;
  readonly label: string;
  readonly hint: string;
}

const LIMITS_TOGGLES: readonly LimitsToggleSpec[] = [
  {
    key: "piBalances",
    label: "Pi API-key balances",
    hint: "Read DeepSeek and Moonshot balances from ~/.pi/agent/auth.json. Leave off if another plugin already provides them.",
  },
  {
    key: "claudeExtraLogins",
    label: "Extra Claude logins",
    hint: "Probe additional CLAUDE_CONFIG_DIR and ZeroSub accounts beyond Paseo's built-in source.",
  },
  {
    key: "antigravityExtraLogins",
    label: "Extra Antigravity profiles",
    hint: "Probe additional --gemini_dir profiles via agy usage --json.",
  },
  {
    key: "codexResetCredits",
    label: "Codex reset credits",
    hint: "Query banked Codex reset credits via codex app-server.",
  },
  {
    key: "quotaHistoryEnabled",
    label: "Quota history",
    hint: "Record local SQLite quota snapshots for per-window history charts (uses Usage history retention).",
  },
  {
    key: "passiveCodexScan",
    label: "Backfill Codex local history",
    hint: "Scan ~/.codex/sessions rollout logs to backfill Codex quota history.",
  },
];

function limitsSettingsKey(serverId: string) {
  return ["limits-settings", serverId] as const;
}

async function saveLimitsSettings(
  api: SettingsApi<LimitsSettings>,
  patch: Partial<LimitsSettings>,
): Promise<MachineWrite> {
  const current = await api.read();
  if (current.status === "error") return { status: "failed", error: current.error };
  if (current.status === "invalid") {
    return { status: "failed", error: `its stored setting is invalid: ${current.error}` };
  }
  return machineWrite(await api.write(current.revision, { ...current.values, ...patch }));
}

function ReadyLimitsSettings({
  theme,
  target,
  api,
  stored,
  onSaved,
}: {
  readonly theme: PluginTheme;
  readonly target: HistoryTarget;
  readonly api: SettingsApi<LimitsSettings>;
  readonly stored: LimitsSettings;
  readonly onSaved: (serverId: string) => void;
}) {
  const [busyKey, setBusyKey] = useState<keyof LimitsSettings | null>(null);
  const [error, setError] = useState<string | null>(null);

  const toggle = async (key: keyof LimitsSettings, next: boolean) => {
    setBusyKey(key);
    setError(null);
    const written = await saveLimitsSettings(api, { [key]: next });
    setBusyKey(null);
    if (written.status !== "saved") {
      setError(writeResultText(written));
    }
    onSaved(target.serverId);
  };

  return (
    <>
      {LIMITS_TOGGLES.map((item) => {
        const disabled =
          busyKey !== null ||
          (item.key === "passiveCodexScan" && !stored.quotaHistoryEnabled);
        return (
          <SettingsRow
            key={item.key}
            label={item.label}
            hint={item.hint}
            error={item.key === LIMITS_TOGGLES[0]!.key ? error : null}
          >
            <Segmented
              theme={theme}
              label={item.label}
              options={ON_OFF_OPTIONS}
              value={stored[item.key] ? "on" : "off"}
              onChange={(value) => {
                if (disabled) return;
                void toggle(item.key, value === "on");
              }}
            />
          </SettingsRow>
        );
      })}
    </>
  );
}

function MachineLimitsSettings({
  theme,
  target,
  api,
  onSaved,
}: {
  readonly theme: PluginTheme;
  readonly target: HistoryTarget;
  readonly api: SettingsApi<LimitsSettings>;
  readonly onSaved: (serverId: string) => void;
}) {
  const read = useQuery({
    queryKey: limitsSettingsKey(target.serverId),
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
      <SettingsRow label="Limits & quota sources">
        <ActivityIndicator size="small" color={theme.colors.foregroundMuted} />
      </SettingsRow>
    );
  }
  if (answer.status !== "ready") {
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
            label={`Reset limits settings on ${target.label}`}
            warning={`This restores the default limits settings (Pi balances ${DEFAULT_LIMITS_SETTINGS.piBalances ? "on" : "off"}, extra probes on).`}
            api={api}
            disabled={false}
            onReset={onSaved}
          />
        ) : null}
      </SettingsRow>
    );
  }
  return (
    <ReadyLimitsSettings
      theme={theme}
      target={target}
      api={api}
      stored={answer.values}
      onSaved={onSaved}
    />
  );
}

export function LimitsSettingsView({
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
    "limits",
    LimitsSettings,
    machines.map((machine) => machine.serverId),
    localServerId,
  );
  const reload = (serverId: string) => {
    void queryClient.invalidateQueries({ queryKey: limitsSettingsKey(serverId) });
    void queryClient.invalidateQueries({ queryKey: ["usage-reports"] });
    void queryClient.invalidateQueries({ queryKey: ["reset-credits"] });
    void queryClient.invalidateQueries({ queryKey: ["claude-logins"] });
    // Read only on a manual refresh, so invalidating would leave cards a toggle turned off.
    void queryClient.resetQueries({ queryKey: ["antigravity-logins"] });
    void queryClient.invalidateQueries({ queryKey: ["quota-history"] });
  };
  const reachable = machines.filter((machine) => apis.has(machine.serverId));
  return (
    <SettingsSection
      title="Limits & quota sources"
      info="Configure optional balance sources, extra local account probes, and SQLite quota history on this machine."
    >
      <SettingsCard>
        {reachable.length === 0 ? (
          <SettingsRow label="No machine here can change limits settings." />
        ) : (
          reachable.map((target) => (
            <MachineLimitsSettings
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

const LIMIT_DISPLAY_OPTIONS = [
  { value: "remaining", label: "Remaining" },
  { value: "used", label: "Used" },
] as const;

function DisplaySettingsView({ theme }: { readonly theme: PluginTheme }) {
  const { preferences, update } = useUsagePreferences();
  return (
    <SettingsSection
      title="Display"
      info="Device preferences for how limits and account emails are shown in Token Tally."
    >
      <SettingsCard>
        <SettingsRow
          label="Limit percentage"
          hint="Show plan limits as remaining allowance (% left) or consumed allowance (% used)."
        >
          <Segmented
            theme={theme}
            label="Limit percentage"
            options={LIMIT_DISPLAY_OPTIONS}
            value={preferences.limitDisplayMode}
            onChange={(limitDisplayMode) => update({ limitDisplayMode })}
          />
        </SettingsRow>
        <SettingsRow
          label="Mask account emails"
          hint="Blur email addresses on Limits cards and hide them in account selectors for screenshots."
        >
          <Segmented
            theme={theme}
            label="Mask account emails"
            options={ON_OFF_OPTIONS}
            value={preferences.maskEmails ? "on" : "off"}
            onChange={(value) => update({ maskEmails: value === "on" })}
          />
        </SettingsRow>
      </SettingsCard>
    </SettingsSection>
  );
}

export function HistorySettingsScreen({ theme, host }: PluginSurfaceProps) {
  const machines = historyTargets(useMachineList(host));
  return (
    <ScrollView>
      <View style={{ gap: space(6) }}>
        <DisplaySettingsView theme={theme} />
        <SettingsSection title="Usage history" info={HISTORY_INFO}>
          <HistorySettingsCard theme={theme} machines={machines} localServerId={host.id} />
        </SettingsSection>
        <LimitsSettingsView theme={theme} machines={machines} localServerId={host.id} />
      </View>
    </ScrollView>
  );
}
