import type { PluginTheme } from "@getpaseo/plugin";
import { SettingsCard, SettingsRow, TextInput } from "@getpaseo/plugin/client/ui";
import { useQueryClient } from "@tanstack/react-query";
import { type ComponentType, useState } from "react";
import { ActivityIndicator, View } from "react-native";
import type { ZodType } from "zod";
import { DEFAULT_RETENTION_DAYS, HistorySettings } from "../shared/historySettings.js";
import type { SettingsTarget } from "./machines.js";
import { ResetInvalid } from "./ResetInvalid.js";
import { GAP, RADIUS, roles, space, TEXT } from "./scale.js";
import { resultText, type WireValues, type WriteResult } from "./settingsApi.js";
import { row } from "./style.js";
import { Button, Segmented, singleLineInputStyle } from "./ui.js";
import { settingsKey, useHostSettings } from "./useHostSettings.js";
import { usageSummaryKey } from "./useMachineUsage.js";

export const HISTORY_INFO =
  "Each machine keeps the usage it has read, so totals stay right after Claude Code deletes old " +
  "transcripts (after 30 days by default). Lowering the limit deletes older history on the next " +
  "refresh; raising it does not bring deleted history back.";

export interface FormProps<Values> {
  readonly theme: PluginTheme;
  readonly machine: string;
  readonly stored: Values;
  readonly save: (change: Partial<Values>) => Promise<WriteResult>;
}

/** The card of one settings document of the machine: its form, or why there is none. */
export function HostSettings<Values extends WireValues & object>({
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
  if (unavailable !== null) {
    return (
      <SettingsCard>
        <SettingsRow label={label} hint={unavailable} />
      </SettingsCard>
    );
  }
  if (!stored) {
    return (
      <SettingsCard>
        <SettingsRow label={loadingLabel}>
          <ActivityIndicator size="small" color={roles(theme).muted} />
        </SettingsRow>
      </SettingsCard>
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
    <SettingsCard>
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
    </SettingsCard>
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
    <SettingsCard>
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
                ...singleLineInputStyle(TEXT.sm.fontSize, space(7.5)),
                color: role.foreground,
                width: 80,
                height: space(8),
                paddingHorizontal: space(3) - 1,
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
    </SettingsCard>
  );
}

/** How long the machine keeps usage whose transcripts are gone, and the form to change it. */
export function HistorySettingsCard({
  theme,
  target,
}: {
  readonly theme: PluginTheme;
  /** Undefined where the page shows no machine whose settings it can reach. */
  readonly target: SettingsTarget | undefined;
}) {
  const client = useQueryClient();
  return target ? (
    <HostSettings
      key={target.serverId}
      theme={theme}
      target={target}
      document="history"
      schema={HistorySettings}
      resetLabel={`Reset history on ${target.label}`}
      warning={`This puts ${target.label} back to the default of ${DEFAULT_RETENTION_DAYS} days.`}
      Form={HistoryForm}
      onSaved={() => void client.invalidateQueries({ queryKey: usageSummaryKey(target.serverId) })}
    />
  ) : (
    <SettingsCard>
      <SettingsRow label="No machine here can change its history setting." />
    </SettingsCard>
  );
}
