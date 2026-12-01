// Ported from T3 Code (MIT, Copyright (c) 2026 T3 Tools Inc.)
// Source: apps/web/src/components/usage/UsagePriceOverrides.tsx (the custom model prices dialog),
// laid out as a list plus one add/edit form instead of T3's editable table.
import type { PluginTheme } from "@getpaseo/plugin";
import { Icon, Modal, TextInput } from "@getpaseo/plugin/client/ui";
import { useQueries, useQueryClient } from "@tanstack/react-query";
import { type ReactNode, useState } from "react";
import { ActivityIndicator, Pressable, Text, View } from "react-native";
import type { HostUsage } from "./hosts.js";
import {
  changeFromForm,
  customRows,
  editorForm,
  type CustomRow,
  type EditorErrors,
  type EditorForm,
  type InvalidMachine,
  type MachineWrite,
  type PriceChange,
  type PriceTarget,
  machineReads,
  priceTargets,
  rateText,
  resetMachine,
  resetResultText,
  retryTargets,
  saveSummary,
  writeDestinations,
  writeMachines,
  writeResultText,
} from "./priceEditor.js";
import { isPriceEdit, PRICE_FIELDS } from "./priceForm.js";
import type { PriceSettingsApi } from "./priceSettings.js";
import { Section, Segmented, textStyles } from "./ui.js";
import { usageSummaryKey } from "./useMachineUsage.js";
import { usePriceSettingsApis } from "./usePriceSettings.js";

interface Attempt {
  readonly change: PriceChange;
  readonly destinations: readonly PriceTarget[];
  readonly results: ReadonlyMap<string, MachineWrite | null>;
}

const MODE_OPTIONS = [
  { value: "price", label: "Price" },
  { value: "alias", label: "Map to" },
] as const;

function TextButton({
  theme,
  label,
  onPress,
  disabled = false,
  primary = false,
  accessibilityLabel,
}: {
  readonly theme: PluginTheme;
  readonly label: string;
  readonly onPress: () => void;
  readonly disabled?: boolean;
  readonly primary?: boolean;
  readonly accessibilityLabel?: string;
}) {
  const { colors } = theme;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? label}
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      hitSlop={4}
      style={{
        paddingHorizontal: primary ? 14 : 8,
        paddingVertical: primary ? 7 : 4,
        borderRadius: 6,
        backgroundColor: primary ? colors.accent : "transparent",
        opacity: disabled ? 0.5 : 1,
      }}
    >
      <Text
        style={{
          fontSize: 13,
          lineHeight: 18,
          fontWeight: "500",
          color: primary ? colors.accentForeground : colors.foreground,
        }}
      >
        {label}
      </Text>
    </Pressable>
  );
}

function Field({
  theme,
  label,
  value,
  placeholder,
  error,
  numeric = false,
  onChange,
}: {
  readonly theme: PluginTheme;
  readonly label: string;
  readonly value: string;
  readonly placeholder?: string;
  readonly error?: string;
  readonly numeric?: boolean;
  readonly onChange: (next: string) => void;
}) {
  const { colors } = theme;
  const text = textStyles(theme);
  return (
    <View style={{ gap: 4, flexGrow: 1, flexBasis: numeric ? 120 : 240 }}>
      <Text style={text.label}>{label}</Text>
      <TextInput
        accessibilityLabel={label}
        value={value}
        placeholder={placeholder}
        placeholderTextColor={colors.foregroundMuted}
        autoCapitalize="none"
        autoCorrect={false}
        inputMode={numeric ? "decimal" : "text"}
        onChangeText={onChange}
        style={{
          ...text.body,
          paddingHorizontal: 10,
          paddingVertical: 6,
          borderRadius: 6,
          borderWidth: 1,
          borderColor: error ? colors.statusDanger : colors.border,
          backgroundColor: colors.surface0,
        }}
      />
      {error ? (
        <Text accessibilityRole="alert" style={[text.label, { color: colors.statusDanger }]}>
          {error}
        </Text>
      ) : null}
    </View>
  );
}

function MachinePicker({
  theme,
  targets,
  unticked,
  disabled,
  onChange,
}: {
  readonly theme: PluginTheme;
  readonly targets: readonly PriceTarget[];
  readonly unticked: ReadonlySet<string>;
  readonly disabled: boolean;
  readonly onChange: (next: ReadonlySet<string>) => void;
}) {
  const text = textStyles(theme);
  const [only] = targets;
  if (targets.length === 1 && only) {
    return <Text style={text.label}>Saves to {only.label}</Text>;
  }
  return (
    <Section theme={theme} title="Apply to" gap={4}>
      {targets.map((target) => {
        const checked = target.unavailable === null && !unticked.has(target.serverId);
        const toggle = () => {
          const next = new Set(unticked);
          if (next.has(target.serverId)) next.delete(target.serverId);
          else next.add(target.serverId);
          onChange(next);
        };
        return (
          <Pressable
            key={target.serverId}
            accessibilityRole="checkbox"
            accessibilityState={{ checked, disabled: disabled || target.unavailable !== null }}
            disabled={disabled || target.unavailable !== null}
            onPress={toggle}
            style={{ flexDirection: "row", alignItems: "center", gap: 8, paddingVertical: 4 }}
          >
            <View
              style={{
                width: 16,
                height: 16,
                borderRadius: 4,
                borderWidth: 1,
                borderColor: theme.colors.border,
                alignItems: "center",
                justifyContent: "center",
              }}
            >
              {checked ? <Icon name="Check" size={12} color={theme.colors.foreground} /> : null}
            </View>
            <Text style={text.body}>{target.label}</Text>
            {target.unavailable ? <Text style={text.label}>{target.unavailable}</Text> : null}
          </Pressable>
        );
      })}
    </Section>
  );
}

function CurrentList({
  theme,
  rows,
  machineCount,
  problems,
  resets,
  loading,
  disabled,
  onEdit,
  onRemove,
}: {
  readonly theme: PluginTheme;
  readonly rows: readonly CustomRow[];
  readonly machineCount: number;
  readonly problems: readonly string[];
  /** A reset control per machine whose stored prices are invalid. */
  readonly resets: ReactNode;
  readonly loading: boolean;
  readonly disabled: boolean;
  readonly onEdit: (model: string) => void;
  readonly onRemove: (model: string) => void;
}) {
  const text = textStyles(theme);
  const { colors } = theme;
  return (
    <Section theme={theme} title="Custom prices and mappings" gap={4}>
      {problems.map((problem) => (
        <Text key={problem} style={[text.label, { color: colors.statusDanger }]}>
          {problem}
        </Text>
      ))}
      {resets}
      {loading ? (
        <ActivityIndicator accessibilityLabel="Loading prices" color={colors.foregroundMuted} />
      ) : rows.length === 0 ? (
        <Text style={text.muted}>No custom prices or mappings yet.</Text>
      ) : (
        rows.map((row) => (
          <View
            key={row.model}
            style={{
              flexDirection: "row",
              alignItems: "center",
              gap: 8,
              paddingVertical: 8,
              borderBottomWidth: 1,
              borderBottomColor: colors.border,
            }}
          >
            <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
              <Text style={text.body}>{row.model}</Text>
              {row.values.map(({ value, machines }) => (
                <Text key={`${machines.join(",")}`} style={text.label}>
                  {rateText(value)}
                  {machineCount > 1 && (row.values.length > 1 || machines.length < machineCount)
                    ? ` · ${machines.join(", ")}`
                    : ""}
                </Text>
              ))}
            </View>
            <TextButton
              theme={theme}
              label="Edit"
              accessibilityLabel={`Edit ${row.model}`}
              disabled={disabled}
              onPress={() => onEdit(row.model)}
            />
            <TextButton
              theme={theme}
              label="Remove"
              accessibilityLabel={`Remove ${row.model}`}
              disabled={disabled}
              onPress={() => onRemove(row.model)}
            />
          </View>
        ))
      )}
    </Section>
  );
}

function FormView({
  theme,
  form,
  errors,
  existing,
  disabled,
  onChange,
  onSave,
  onClear,
}: {
  readonly theme: PluginTheme;
  readonly form: EditorForm;
  readonly errors: EditorErrors;
  readonly existing: boolean;
  readonly disabled: boolean;
  readonly onChange: (next: EditorForm) => void;
  readonly onSave: () => void;
  readonly onClear: () => void;
}) {
  const text = textStyles(theme);
  const setPrice = (key: keyof EditorForm["price"], value: string) =>
    onChange({ ...form, price: { ...form.price, [key]: value } });
  return (
    <Section
      theme={theme}
      title={existing ? `Change ${form.price.model.trim()}` : "Add a model"}
      gap={12}
      aside={
        <Segmented
          theme={theme}
          label="Price or mapping"
          options={MODE_OPTIONS}
          value={form.mode}
          onChange={(mode) => onChange({ ...form, mode })}
        />
      }
    >
      <Field
        theme={theme}
        label="Model ID"
        value={form.price.model}
        placeholder="e.g. gpt-6.2-preview"
        error={errors.model}
        onChange={(value) => setPrice("model", value)}
      />
      {form.mode === "alias" ? (
        <Field
          theme={theme}
          label="Map to"
          value={form.target}
          placeholder="The model whose prices it uses"
          error={errors.target}
          onChange={(target) => onChange({ ...form, target })}
        />
      ) : (
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 12 }}>
          {PRICE_FIELDS.map((field) => (
            <Field
              key={field.key}
              theme={theme}
              numeric
              label={field.label}
              value={form.price[field.key]}
              placeholder={field.optional ? "Input price" : "0.00"}
              error={errors[field.key]}
              onChange={(next) => {
                if (isPriceEdit(form.price[field.key], next)) setPrice(field.key, next);
              }}
            />
          ))}
        </View>
      )}
      <Text style={text.label}>
        {form.mode === "alias"
          ? "Its usage counts, and is priced, as the model it maps to."
          : "USD per million tokens. Blank cache prices use the input price; 0 means free."}
      </Text>
      <View style={{ flexDirection: "row", justifyContent: "flex-end", gap: 8 }}>
        <TextButton theme={theme} label="Clear" disabled={disabled} onPress={onClear} />
        <TextButton theme={theme} label="Save" primary disabled={disabled} onPress={onSave} />
      </View>
    </Section>
  );
}

function SaveStatus({
  theme,
  attempt,
  pending,
  onRetry,
}: {
  readonly theme: PluginTheme;
  readonly attempt: Attempt;
  readonly pending: boolean;
  readonly onRetry: () => void;
}) {
  const text = textStyles(theme);
  const { colors } = theme;
  const results = attempt.destinations.map((destination) => ({
    serverId: destination.serverId,
    label: destination.label,
    result: attempt.results.get(destination.serverId) ?? null,
  }));
  const summary = saveSummary(results);
  const tone = {
    pending: colors.foregroundMuted,
    success: colors.statusSuccess,
    partial: colors.statusWarning,
    failed: colors.statusDanger,
  }[summary.tone];
  return (
    <View accessibilityLiveRegion="polite" style={{ gap: 4 }}>
      <Text style={[text.body, { color: tone }]}>{summary.text}</Text>
      {results.length > 1 || summary.tone !== "success"
        ? results.map(({ serverId, label, result }) => (
            <View key={serverId} style={{ flexDirection: "row", gap: 12 }}>
              <Text style={[text.label, { flexShrink: 0 }]}>{label}</Text>
              <Text
                style={[
                  text.label,
                  { flex: 1, textAlign: "right" },
                  result !== null && result.status !== "saved"
                    ? { color: colors.statusDanger }
                    : null,
                ]}
              >
                {writeResultText(result)}
              </Text>
            </View>
          ))
        : null}
      {summary.tone === "partial" || summary.tone === "failed" ? (
        <View style={{ flexDirection: "row", justifyContent: "flex-end" }}>
          <TextButton theme={theme} label="Retry failed" disabled={pending} onPress={onRetry} />
        </View>
      ) : null}
    </View>
  );
}

function useMachineSettings(
  targets: readonly PriceTarget[],
  apis: ReadonlyMap<string, PriceSettingsApi>,
) {
  return useQueries({
    queries: targets.map((target) => ({
      queryKey: ["price-settings", target.serverId] as const,
      queryFn: () => apis.get(target.serverId)!.read(),
      enabled: target.unavailable === null,
      staleTime: 0,
    })),
    combine: (results) => machineReads(targets, results),
  });
}

function ResetInvalid({
  theme,
  machine,
  api,
  disabled,
  onReset,
}: {
  readonly theme: PluginTheme;
  readonly machine: InvalidMachine;
  readonly api: PriceSettingsApi;
  readonly disabled: boolean;
  readonly onReset: (serverId: string) => void;
}) {
  const text = textStyles(theme);
  const [step, setStep] = useState<"idle" | "confirm" | "pending">("idle");
  const [failure, setFailure] = useState<MachineWrite | null>(null);
  const reset = async () => {
    setStep("pending");
    const result = await resetMachine(api, machine.revision);
    setStep("idle");
    if (result.status === "saved") onReset(machine.serverId);
    else setFailure(result);
  };
  if (step === "idle") {
    return (
      <View style={{ gap: 2 }}>
        <View style={{ flexDirection: "row" }}>
          <TextButton
            theme={theme}
            label={`Reset prices on ${machine.label}`}
            disabled={disabled}
            onPress={() => {
              setFailure(null);
              setStep("confirm");
            }}
          />
        </View>
        {failure ? (
          <Text style={[text.label, { color: theme.colors.statusDanger }]}>
            {resetResultText(failure)}
          </Text>
        ) : null}
      </View>
    );
  }
  return (
    <View accessibilityLiveRegion="polite" style={{ gap: 4 }}>
      <Text style={text.label}>
        {step === "pending"
          ? resetResultText(null)
          : `This deletes every custom price and mapping stored on ${machine.label}.`}
      </Text>
      <View style={{ flexDirection: "row", gap: 8 }}>
        <TextButton
          theme={theme}
          label="Cancel"
          disabled={step === "pending"}
          onPress={() => setStep("idle")}
        />
        <TextButton
          theme={theme}
          label="Reset"
          primary
          accessibilityLabel={`Confirm reset on ${machine.label}`}
          disabled={step === "pending"}
          onPress={() => void reset()}
        />
      </View>
    </View>
  );
}

export function PriceEditor({
  theme,
  hosts,
  localServerId,
  initialModel,
  onClose,
}: {
  readonly theme: PluginTheme;
  /** The machines the usage screen shows, in display order. */
  readonly hosts: readonly HostUsage[];
  readonly localServerId: string;
  readonly initialModel: string | undefined;
  readonly onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const apis = usePriceSettingsApis(
    hosts.map((host) => host.serverId),
    localServerId,
  );
  const targets = priceTargets(hosts, (serverId) => apis.has(serverId));
  const [unticked, setUnticked] = useState<ReadonlySet<string>>(new Set());
  const destinations = writeDestinations(targets, unticked);
  const settings = useMachineSettings(targets, apis);
  const shown = settings.machines.filter((machine) =>
    destinations.some((destination) => destination.serverId === machine.serverId),
  );
  const rows = customRows(shown);
  // Until the user types, the form follows the saved value of the model it opened with.
  const [typed, setTyped] = useState<EditorForm | null>(null);
  const form = typed ?? editorForm(initialModel ?? "", rows);
  const [errors, setErrors] = useState<EditorErrors>({});
  const [attempt, setAttempt] = useState<Attempt | null>(null);
  const [pending, setPending] = useState(false);

  const reload = (serverId: string) => {
    void queryClient.invalidateQueries({ queryKey: ["price-settings", serverId] });
    void queryClient.invalidateQueries({ queryKey: usageSummaryKey(serverId) });
  };
  const edit = (next: EditorForm) => {
    setTyped(next);
    setErrors({});
  };
  const run = async (change: PriceChange, to: readonly PriceTarget[]) => {
    if (pending || to.length === 0) return;
    setPending(true);
    setAttempt({ change, destinations: to, results: new Map(to.map((t) => [t.serverId, null])) });
    const results = await writeMachines(
      to.map((target) => ({ serverId: target.serverId, api: apis.get(target.serverId)! })),
      change,
      (serverId, result) =>
        setAttempt((previous) =>
          previous && { ...previous, results: new Map(previous.results).set(serverId, result) },
        ),
    );
    setPending(false);
    for (const target of to) reload(target.serverId);
    const allSaved = [...results.values()].every((result) => result.status === "saved");
    if (allSaved && change.kind !== "remove") {
      edit(editorForm("", []));
    }
  };
  const save = () => {
    const parsed = changeFromForm(form);
    if (!parsed.ok) setErrors(parsed.errors);
    else void run(parsed.change, destinations);
  };
  const retry = () => {
    if (!attempt) return;
    void run(attempt.change, retryTargets(attempt.destinations, attempt.results));
  };

  return (
    <Modal
      title="Custom prices"
      open
      onOpenChange={(open) => {
        if (!open && !pending) onClose();
      }}
    >
      <Modal.Content>
        {targets.length === 0 ? (
          <Text style={textStyles(theme).muted}>No machine here can save custom prices.</Text>
        ) : (
          <View style={{ gap: 20 }}>
            <MachinePicker
              theme={theme}
              targets={targets}
              unticked={unticked}
              disabled={pending}
              onChange={(next) => {
                setUnticked(next);
                setAttempt(null);
              }}
            />
            <CurrentList
              theme={theme}
              resets={settings.invalid.map((machine) => (
                <ResetInvalid
                  key={machine.serverId}
                  theme={theme}
                  machine={machine}
                  api={apis.get(machine.serverId)!}
                  disabled={pending}
                  onReset={reload}
                />
              ))}
              rows={rows}
              machineCount={shown.length}
              problems={settings.problems}
              loading={settings.loading}
              disabled={pending || destinations.length === 0}
              onEdit={(model) => edit(editorForm(model, rows))}
              onRemove={(model) => void run({ kind: "remove", model }, destinations)}
            />
            <FormView
              theme={theme}
              form={form}
              errors={errors}
              existing={rows.some((row) => row.model === form.price.model.trim())}
              disabled={pending || destinations.length === 0}
              onChange={edit}
              onSave={save}
              onClear={() => edit(editorForm("", []))}
            />
            {attempt ? (
              <SaveStatus theme={theme} attempt={attempt} pending={pending} onRetry={retry} />
            ) : null}
          </View>
        )}
      </Modal.Content>
    </Modal>
  );
}
