import type { PluginTheme } from "@getpaseo/plugin";
import type { PluginSurfaceProps } from "@getpaseo/plugin/client";
import { SettingsCard, SettingsRow, SettingsSection, TextInput } from "@getpaseo/plugin/client/ui";
import { useQueryClient } from "@tanstack/react-query";
import { type ComponentType, useState } from "react";
import { ActivityIndicator, ScrollView, View } from "react-native";
import type { ZodType } from "zod";
import { DEFAULT_RETENTION_DAYS, HistorySettings } from "../shared/historySettings.js";
import { DEFAULT_LIMITS_SETTINGS, LimitsSettings } from "../shared/limitsSettings.js";
import type { SettingsTarget } from "./machines.js";
import { ResetInvalid } from "./ResetInvalid.js";
import { GAP, RADIUS, roles, space, TEXT } from "./scale.js";
import { resultText, type WireValues, type WriteResult } from "./settingsApi.js";
import { row } from "./style.js";
import { Button, type ChoiceProps, Segmented, singleLineInputStyle } from "./ui.js";
import { settingsKey, useHostSettings } from "./useHostSettings.js";
import { rereadLimitSources } from "./useLimitsData.js";
import { usageSummaryKey, useMachineList } from "./useMachineUsage.js";
import { useUsagePreferences } from "./useUsagePreferences.js";

export const HISTORY_INFO =
  "Each machine keeps the usage it has read, so totals stay right after Claude Code deletes old " +
  "transcripts (after 30 days by default). Lowering the limit deletes older history on the next " +
  "refresh; raising it does not bring deleted history back.";

interface FormProps<Values> {
  readonly theme: PluginTheme;
  readonly machine: string;
  readonly stored: Values;
  readonly save: (change: Partial<Values>) => Promise<WriteResult>;
}

/** One settings document of the machine: its form, or why there is none. */
function HostSettings<Values extends WireValues & object>({
  theme,
  target: { serverId, label, unavailable },
  document,
  schema,
  loadingLabel = label,
  resetLabel,
  warning,
  Form,
  onSaved,
}: {
  readonly theme: PluginTheme;
  readonly target: SettingsTarget;
  readonly document: "history" | "limits";
  readonly schema: ZodType<Values>;
  readonly loadingLabel?: string;
  readonly resetLabel: string;
  readonly warning: string;
  readonly Form: ComponentType<FormProps<Values>>;
  readonly onSaved: () => void;
}) {
  const client = useQueryClient();
  const { stored, save, reset } = useHostSettings(document, schema, serverId, {
    enabled: unavailable === null,
  });
  const settled = () => {
    void client.invalidateQueries({ queryKey: settingsKey(document, serverId) });
    onSaved();
  };
  if (unavailable !== null) return <SettingsRow label={label} hint={unavailable} />;
  if (!stored) {
    return (
      <SettingsRow label={loadingLabel}>
        <ActivityIndicator size="small" color={roles(theme).muted} />
      </SettingsRow>
    );
  }
  if (stored.status === "ready") {
    return (
      <Form
        theme={theme}
        machine={label}
        stored={stored.values}
        save={async (change) => {
          const result = await save((values) => ({ ...values, ...change }));
          settled();
          return result;
        }}
      />
    );
  }
  const problem =
    stored.status === "error" ? "Could not read the setting" : "Stored setting is invalid";
  return (
    <SettingsRow label={label} error={`${problem} · ${stored.error}`}>
      {stored.status === "invalid" ? (
        <ResetInvalid
          theme={theme}
          machine={label}
          label={resetLabel}
          warning={warning}
          reset={() => reset(stored.revision)}
          onReset={settled}
        />
      ) : null}
    </SettingsRow>
  );
}

const KEEP_OPTIONS = [
  { value: "days", label: "Days" },
  { value: "unlimited", label: "Unlimited" },
] as const;

function HistoryForm({
  theme,
  machine,
  stored: { retentionDays },
  save,
}: FormProps<HistorySettings>) {
  const role = roles(theme);
  // Until the user edits, the form follows the stored value.
  const [typed, setTyped] = useState<{ unlimited: boolean; days: string } | null>(null);
  const [invalid, setInvalid] = useState(false);
  // undefined: nothing saved yet; null: a save is running.
  const [result, setResult] = useState<WriteResult | null | undefined>();
  const { unlimited, days } = typed ?? {
    unlimited: retentionDays === null,
    days: String(retentionDays ?? ""),
  };
  const edit = (change: Partial<NonNullable<typeof typed>>) => {
    setTyped({ unlimited, days, ...change });
    setInvalid(false);
    setResult(undefined);
  };
  const submit = async () => {
    const kept = days.trim();
    if (!unlimited && !(/^\d+$/.test(kept) && Number(kept) >= 1)) {
      setInvalid(true);
      return;
    }
    setResult(null);
    const written = await save({ retentionDays: unlimited ? null : Number(kept) });
    setResult(written);
    if (written.status === "saved") setTyped(null);
  };
  const keeps =
    retentionDays === null
      ? "Keeps unlimited"
      : `Keeps ${retentionDays} ${retentionDays === 1 ? "day" : "days"}`;
  const failed = result && result.status !== "saved" ? resultText(result, "Not saved") : null;
  const progress = result === null ? " · Saving…" : result?.status === "saved" ? " · Saved" : "";
  return (
    <SettingsRow
      label={machine}
      hint={keeps + progress}
      error={invalid ? "Enter a whole number of days, 1 or more." : failed}
    >
      <View style={row(GAP.related, { flexWrap: "wrap" })}>
        <Segmented
          theme={theme}
          label={`Keep history on ${machine}`}
          options={KEEP_OPTIONS}
          value={unlimited ? "unlimited" : "days"}
          onChange={(keep) => edit({ unlimited: keep === "unlimited" })}
        />
        {unlimited ? null : (
          <TextInput
            accessibilityLabel={`Days of history on ${machine}`}
            value={days}
            underlineColorAndroid="transparent"
            inputMode="numeric"
            onChangeText={(next) => edit({ days: next })}
            onSubmitEditing={() => void submit()}
            style={{
              ...singleLineInputStyle(TEXT.sm.fontSize, TEXT.sm.lineHeight),
              color: role.foreground,
              width: 80,
              height: space(8),
              paddingHorizontal: space(2),
              borderRadius: RADIUS.lg,
              borderWidth: 1,
              borderColor: invalid ? role.destructive : role.border,
              backgroundColor: role.background,
            }}
          />
        )}
        <Button
          theme={theme}
          label="Save"
          accessibilityLabel={`Save history on ${machine}`}
          disabled={result === null}
          onPress={() => void submit()}
        />
      </View>
    </SettingsRow>
  );
}

interface SettingsViewProps {
  readonly theme: PluginTheme;
  /** Undefined where the page shows no machine whose settings it can reach. */
  readonly target: SettingsTarget | undefined;
}

/** How long the machine keeps usage whose transcripts are gone, and the form to change it. */
export function HistorySettingsCard({ theme, target }: SettingsViewProps) {
  const client = useQueryClient();
  return (
    <SettingsCard>
      {target ? (
        <HostSettings
          key={target.serverId}
          theme={theme}
          target={target}
          document="history"
          schema={HistorySettings}
          resetLabel={`Reset history on ${target.label}`}
          warning={`This puts ${target.label} back to the default of ${DEFAULT_RETENTION_DAYS} days.`}
          Form={HistoryForm}
          onSaved={() =>
            void client.invalidateQueries({ queryKey: usageSummaryKey(target.serverId) })
          }
        />
      ) : (
        <SettingsRow label="No machine here can change its history setting." />
      )}
    </SettingsCard>
  );
}

function ChoiceSetting<Value extends string>({
  hint,
  error = null,
  ...choice
}: ChoiceProps<Value> & { readonly hint: string; readonly error?: string | null }) {
  return (
    <SettingsRow label={choice.label} hint={hint} error={error}>
      <Segmented {...choice} />
    </SettingsRow>
  );
}

const ON_OFF = [
  { value: "on", label: "On" },
  { value: "off", label: "Off" },
] as const;

const LIMITS_TOGGLES: readonly {
  readonly key: keyof LimitsSettings;
  readonly label: string;
  readonly hint: string;
}[] = [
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

function LimitsForm({ theme, stored, save }: FormProps<LimitsSettings>) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const toggle = async (key: keyof LimitsSettings, on: boolean) => {
    if (busy || (key === "passiveCodexScan" && !stored.quotaHistoryEnabled)) return;
    setBusy(true);
    setError(null);
    const written = await save({ [key]: on });
    setBusy(false);
    if (written.status !== "saved") setError(resultText(written, "Not saved"));
  };
  return LIMITS_TOGGLES.map(({ key, label, hint }, index) => (
    <ChoiceSetting
      key={key}
      theme={theme}
      label={label}
      hint={hint}
      error={index === 0 ? error : null}
      options={ON_OFF}
      value={stored[key] ? "on" : "off"}
      onChange={(value) => void toggle(key, value === "on")}
    />
  ));
}

const LIMIT_DISPLAY_OPTIONS = [
  { value: "remaining", label: "Remaining" },
  { value: "used", label: "Used" },
] as const;

export function HistorySettingsScreen({ theme, host }: PluginSurfaceProps) {
  const client = useQueryClient();
  const { preferences, update } = useUsagePreferences();
  const machine = useMachineList(host).find(({ serverId }) => serverId === host.id);
  const target = machine && {
    serverId: machine.serverId,
    label: machine.label,
    unavailable: machine.status === "online" ? null : machine.status,
  };
  return (
    <ScrollView>
      <View style={{ gap: GAP.panel }}>
        <SettingsSection
          title="Display"
          info="Device preferences for how limits and account emails are shown in Token Tally."
        >
          <SettingsCard>
            <ChoiceSetting
              theme={theme}
              label="Limit percentage"
              hint="Show plan limits as remaining allowance (% left) or consumed allowance (% used)."
              options={LIMIT_DISPLAY_OPTIONS}
              value={preferences.limitDisplayMode}
              onChange={(limitDisplayMode) => update({ limitDisplayMode })}
            />
            <ChoiceSetting
              theme={theme}
              label="Mask account emails"
              hint="Blur email addresses on Limits cards and hide them in account selectors for screenshots."
              options={ON_OFF}
              value={preferences.maskEmails ? "on" : "off"}
              onChange={(value) => update({ maskEmails: value === "on" })}
            />
          </SettingsCard>
        </SettingsSection>
        <SettingsSection title="Usage history" info={HISTORY_INFO}>
          <HistorySettingsCard theme={theme} target={target} />
        </SettingsSection>
        <SettingsSection
          title="Limits & quota sources"
          info="Configure optional balance sources, extra local account probes, and SQLite quota history on this machine."
        >
          <SettingsCard>
            {target ? (
              <HostSettings
                key={target.serverId}
                theme={theme}
                target={target}
                document="limits"
                schema={LimitsSettings}
                loadingLabel="Limits & quota sources"
                resetLabel={`Reset limits settings on ${target.label}`}
                warning={`This restores the default limits settings (Pi balances ${DEFAULT_LIMITS_SETTINGS.piBalances ? "on" : "off"}, extra probes on).`}
                Form={LimitsForm}
                onSaved={() => rereadLimitSources(client)}
              />
            ) : (
              <SettingsRow label="No machine here can change limits settings." />
            )}
          </SettingsCard>
        </SettingsSection>
      </View>
    </ScrollView>
  );
}
