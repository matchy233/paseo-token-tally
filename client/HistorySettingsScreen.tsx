import type { PluginSurfaceProps } from "@getpaseo/plugin/client";
import {
  SettingsCard,
  SettingsRow,
  SettingsSection,
  SettingsSwitch,
} from "@getpaseo/plugin/client/ui";
import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { ScrollView } from "react-native";
import { DEFAULT_LIMITS_SETTINGS, LimitsSettings } from "../shared/limitsSettings.js";
import {
  type FormProps,
  HISTORY_INFO,
  HistorySettingsCard,
  HostSettings,
} from "./HistorySettings.js";
import { resultText } from "./settingsApi.js";
import { Segmented } from "./ui.js";
import { rereadLimitSources } from "./useLimitsData.js";
import { useMachineList } from "./useMachineUsage.js";
import { useUsagePreferences } from "./useUsagePreferences.js";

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

function LimitsForm({ stored, save }: FormProps<LimitsSettings>) {
  // By switch: null while it is being saved, and afterwards why it could not be.
  const [states, setStates] = useState<Partial<Record<keyof LimitsSettings, string | null>>>({});
  const toggle = async (key: keyof LimitsSettings, on: boolean) => {
    setStates((others) => ({ ...others, [key]: null }));
    const written = await save({ [key]: on });
    const error = written.status === "saved" ? undefined : resultText(written, "Not saved");
    setStates((others) => ({ ...others, [key]: error }));
  };
  return (
    <SettingsCard>
      {LIMITS_TOGGLES.map(({ key, label, hint }) => (
        <SettingsSwitch
          key={key}
          label={label}
          hint={hint}
          error={states[key] ?? undefined}
          value={stored[key]}
          disabled={
            states[key] === null || (key === "passiveCodexScan" && !stored.quotaHistoryEnabled)
          }
          onValueChange={(on) => void toggle(key, on)}
        />
      ))}
    </SettingsCard>
  );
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
          <SettingsSwitch
            label="Mask account emails"
            hint="Blur email addresses on Limits cards and hide them in account selectors for screenshots."
            value={preferences.maskEmails}
            onValueChange={(maskEmails) => update({ maskEmails })}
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
            onSaved={() => rereadLimitSources(client)}
          >
            {(form) => <LimitsForm {...form} />}
          </HostSettings>
        ) : (
          <SettingsCard>
            <SettingsRow label="No machine here can change limits settings." />
          </SettingsCard>
        )}
      </SettingsSection>
    </ScrollView>
  );
}
