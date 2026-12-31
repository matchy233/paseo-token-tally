import type { PluginTheme } from "@getpaseo/plugin";
import { SettingsCard, SettingsRow } from "@getpaseo/plugin/client/ui";
import { useQueryClient } from "@tanstack/react-query";
import { type ReactNode, useState } from "react";
import { ActivityIndicator, View } from "react-native";
import type { ZodType } from "zod";
import { DEFAULT_RETENTION_DAYS, HistorySettings } from "../shared/historySettings.js";
import { Field } from "./Field.js";
import type { SettingsTarget } from "./machines.js";
import { ResetInvalid } from "./ResetInvalid.js";
import { GAP, roles } from "./scale.js";
import { resultText, type WireValues, type WriteResult } from "./settingsApi.js";
import { row } from "./style.js";
import { Button, Segmented } from "./ui.js";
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

/** The card of one settings document of the machine: its form as `children`, or why there is none. */
export function HostSettings<Values extends WireValues & object>({
  theme,
  target: { serverId, label, unavailable },
  document,
  schema,
  loadingLabel = label,
  resetLabel,
  warning,
  onSaved,
  children,
}: {
  readonly theme: PluginTheme;
  readonly target: SettingsTarget;
  readonly document: "history" | "limits";
  readonly schema: ZodType<Values>;
  readonly loadingLabel?: string;
  readonly resetLabel: string;
  readonly warning: string;
  readonly onSaved: () => void;
  readonly children: (form: FormProps<Values>) => ReactNode;
}) {
  const client = useQueryClient();
  const { stored, save, reset } = useHostSettings(document, schema, serverId, {
    enabled: unavailable === null,
  });
  const reread = () => {
    onSaved();
    return client.invalidateQueries({ queryKey: settingsKey(document, serverId) });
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
    return children({
      theme,
      machine: label,
      stored: stored.values,
      save: async (change) => {
        const result = await save((values) => ({ ...values, ...change }));
        // The form shows what is stored, so it is not done before it shows the change.
        await reread();
        return result;
      },
    });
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
            onReset={reread}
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

interface HistoryFormState {
  /** Null until the user edits: the form follows the stored value. */
  readonly typed: { readonly unlimited: boolean; readonly days: string } | null;
  readonly invalid?: boolean;
  /** undefined: nothing saved since the last edit; null: a save is running. */
  readonly result?: WriteResult | null;
}

export const useHistoryFormState = () => useState<HistoryFormState>({ typed: null });

function HistoryForm({
  theme,
  machine,
  stored: { retentionDays },
  save,
  state,
}: FormProps<HistorySettings> & Pick<HistorySettingsCardProps, "state">) {
  const own = useHistoryFormState();
  const [{ typed, invalid = false, result }, setState] = state ?? own;
  const { unlimited, days } = typed ?? {
    unlimited: retentionDays === null,
    days: String(retentionDays ?? ""),
  };
  const edit = (change: Partial<NonNullable<typeof typed>>) =>
    setState({ typed: { unlimited, days, ...change } });
  const submit = async () => {
    const kept = days.trim();
    if (!unlimited && !(/^\d+$/.test(kept) && Number(kept) >= 1)) {
      setState((latest) => ({ ...latest, invalid: true }));
      return;
    }
    setState((latest) => ({ ...latest, result: null }));
    const written = await save({ retentionDays: unlimited ? null : Number(kept) });
    // What was typed since then is not saved yet.
    setState((latest) => ({
      ...latest,
      typed: written.status === "saved" && latest.typed === typed ? null : latest.typed,
      result: written,
    }));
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
            <Field
              theme={theme}
              size="default"
              label={`Days of history on ${machine}`}
              value={days}
              invalid={invalid}
              inputMode="numeric"
              onChangeText={(next) => edit({ days: next })}
              onSubmitEditing={() => void submit()}
              style={{ width: 80 }}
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

interface HistorySettingsCardProps {
  readonly theme: PluginTheme;
  /** Undefined where the page shows no machine whose settings it can reach. */
  readonly target: SettingsTarget | undefined;
  /** From whoever opens the card in a dialog, whose content another layout draws anew. */
  readonly state?: ReturnType<typeof useHistoryFormState>;
}

/** How long the machine keeps usage whose transcripts are gone, and the form to change it. */
export function HistorySettingsCard({ theme, target, state }: HistorySettingsCardProps) {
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
      onSaved={() => void client.invalidateQueries({ queryKey: usageSummaryKey(target.serverId) })}
    >
      {(form) => <HistoryForm {...form} state={state} />}
    </HostSettings>
  ) : (
    <SettingsCard>
      <SettingsRow label="No machine here can change its history setting." />
    </SettingsCard>
  );
}
