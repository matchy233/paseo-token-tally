// Ported from T3 Code (MIT, Copyright (c) 2026 T3 Tools Inc.)
// Source: apps/web/src/components/usage/UsagePriceOverrides.tsx (the custom model prices dialog).
import type { PluginTheme } from "@getpaseo/plugin";
import { useQueries, useQueryClient } from "@tanstack/react-query";
import { memo, type ReactNode, useMemo, useState } from "react";
import { ActivityIndicator, ScrollView, Text, View } from "react-native";
import { PriceSettings } from "../shared/priceSettings.js";
import { Dialog, DialogFooter, DialogPanel } from "./Dialog.js";
import type { HostUsage } from "./hosts.js";
import { machineReads, type PriceTarget, priceTargets } from "./priceEditor.js";
import type { PriceSettingsApi } from "./priceSettings.js";
import { PriceRows, TableHeader } from "./PriceTableRows.js";
import {
  type Attempt,
  customModels,
  destinationLabel,
  draftErrors,
  failedTargets,
  initialDrafts,
  isEmptyDraft,
  locksTargets,
  type PriceDraft,
  retargetDrafts,
  selectionLabel,
  startAttempt,
  type TableTarget,
  tableErrors,
  tableTargets,
  withResult,
  writeTable,
} from "./priceTable.js";
import { GAP, RADIUS, roles, space, TEXT, WEIGHT } from "./scale.js";
import { writeResultText } from "./settingsApi.js";
import { Button, ResetInvalid } from "./SettingsControls.js";
import { FilterMenu } from "./menu.js";
import {  } from "./ui.js";
import { usageSummaryKey } from "./useMachineUsage.js";
import { useSettingsApis } from "./useSettingsApis.js";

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

const DESCRIPTION =
  "Prices and mappings apply to all past and future usage on the machines you select.";

export function PriceEditor({
  theme,
  hosts,
  localServerId,
  initialSelected,
  initialModel,
  onClose,
}: {
  readonly theme: PluginTheme;
  /** Every machine of the usage screen, in display order. */
  readonly hosts: readonly HostUsage[];
  readonly localServerId: string;
  /** The machines the screen shows, or null when it shows them all. */
  readonly initialSelected: ReadonlySet<string> | null;
  readonly initialModel: string | undefined;
  readonly onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const apis = useSettingsApis(
    "prices",
    PriceSettings,
    hosts.map((host) => host.serverId),
    localServerId,
  );
  const targets = priceTargets(hosts, (serverId) => apis.has(serverId));
  const settings = useMachineSettings(targets, apis);
  const [pending, setPending] = useState(false);
  const reload = (serverId: string) => {
    void queryClient.invalidateQueries({ queryKey: ["price-settings", serverId] });
    void queryClient.invalidateQueries({ queryKey: usageSummaryKey(serverId) });
  };
  const resets = settings.invalid.map((machine) => (
    <ResetInvalid
      key={machine.serverId}
      theme={theme}
      machine={machine}
      label={`Reset prices on ${machine.label}`}
      warning={`This deletes every custom price and mapping stored on ${machine.label}.`}
      api={apis.get(machine.serverId)!}
      disabled={pending}
      onReset={reload}
    />
  ));
  const role = roles(theme);
  const notices = (
    <>
      {settings.problems.map((problem) => (
        <Text key={problem} style={{ color: role.destructive, ...TEXT.xs }}>
          {problem}
        </Text>
      ))}
      {resets}
    </>
  );
  return (
    <Dialog
      theme={theme}
      title="Custom model prices"
      description={DESCRIPTION}
      maxWidth={896}
      overlayFrom={TABLE_MIN_WIDTH + 2 * (space(4) + space(6)) + 2}
      onClose={() => {
        if (!pending) onClose();
      }}
    >
      {settings.loading ? (
        <DialogPanel>
          {notices}
          <ActivityIndicator accessibilityLabel="Loading prices" color={role.muted} />
        </DialogPanel>
      ) : (
        <PriceTable
          theme={theme}
          targets={tableTargets(targets, settings.machines)}
          initialSelected={initialSelected}
          initialModel={initialModel}
          apis={apis}
          pending={pending}
          notices={notices}
          onPendingChange={setPending}
          onSaved={reload}
        />
      )}
    </Dialog>
  );
}

function useTableSave(
  apis: ReadonlyMap<string, PriceSettingsApi>,
  onPendingChange: (pending: boolean) => void,
  onSaved: (serverId: string) => void,
  onAllSaved: () => void,
) {
  const [attempt, setAttempt] = useState<Attempt | null>(null);
  const save = async (
    retry: boolean,
    edits: readonly PriceDraft[],
    destinations: readonly TableTarget[],
  ) => {
    if (destinations.length === 0 || edits.length === 0) return;
    onPendingChange(true);
    setAttempt((previous) => startAttempt(previous, retry, edits, destinations));
    const results = await writeTable(
      destinations.map((target) => ({ ...target, api: apis.get(target.serverId)! })),
      edits,
      (serverId, result) => setAttempt((previous) => withResult(previous, serverId, result)),
    );
    onPendingChange(false);
    for (const target of destinations) onSaved(target.serverId);
    if ([...results.values()].every((result) => result.status === "saved")) onAllSaved();
  };
  return { attempt, setAttempt, save };
}

/** Mounted once every machine's prices are read, so the first row can check what they hold. */
function PriceTable({
  theme,
  targets,
  initialSelected,
  initialModel,
  apis,
  pending,
  notices,
  onPendingChange,
  onSaved,
}: {
  readonly theme: PluginTheme;
  readonly targets: readonly TableTarget[];
  readonly initialSelected: ReadonlySet<string> | null;
  readonly initialModel: string | undefined;
  readonly apis: ReadonlyMap<string, PriceSettingsApi>;
  readonly pending: boolean;
  readonly notices: ReactNode;
  readonly onPendingChange: (pending: boolean) => void;
  readonly onSaved: (serverId: string) => void;
}) {
  const [selectedIds, setSelectedIds] = useState(initialSelected);
  const targetsIn = (ids: ReadonlySet<string> | null) =>
    targets.filter((target) => ids === null || ids.has(target.serverId));
  const selected = targetsIn(selectedIds);
  const [drafts, setDrafts] = useState<readonly PriceDraft[]>(() =>
    initialDrafts(initialModel, selected),
  );
  const [nextRowId, setNextRowId] = useState(0);
  const { attempt, setAttempt, save } = useTableSave(apis, onPendingChange, onSaved, () =>
    setDrafts([]),
  );
  const models = customModels(selected);
  const staged = drafts.filter((draft) => !isEmptyDraft(draft));
  const { errors, awaitingPrice } = draftErrors(
    tableErrors(selected, staged),
    drafts,
    models,
    attempt !== null,
  );
  const failed = failedTargets(attempt);
  const hasChanges = staged.length > 0;
  const changeDrafts = (next: readonly PriceDraft[]) => {
    setDrafts(next);
    setAttempt(null);
  };
  const retry = failed.length > 0;

  return (
    <>
      <DialogPanel beforeFooter>
        {notices}
        <ApplyTo
          theme={theme}
          targets={targets}
          selectedIds={selectedIds}
          selected={selected}
          disabled={pending || locksTargets(drafts)}
          onChange={(ids) => {
            setSelectedIds(ids);
            changeDrafts(retargetDrafts(drafts, initialModel, targetsIn(ids)));
          }}
        />
        {selected.length === 0 ? (
          <NoSelection theme={theme} hasMachines={targets.length > 0} />
        ) : (
          <TableBody
            theme={theme}
            selected={selected}
            models={models}
            drafts={drafts}
            attempted={attempt !== null}
            errors={errors}
            awaitingPrice={awaitingPrice}
            locked={pending || retry}
            onAdd={() => {
              setNextRowId(nextRowId + 1);
              changeDrafts([
                ...drafts,
                { id: `new:${nextRowId}`, model: "", isNew: true, values: {} },
              ]);
            }}
            onChange={changeDrafts}
          />
        )}
        {attempt ? <SaveStatus theme={theme} attempt={attempt} /> : null}
      </DialogPanel>
      <Footer
        theme={theme}
        destination={destinationLabel(selected)}
        hasChanges={hasChanges}
        failed={retry}
        pending={pending}
        canSave={retry || (hasChanges && errors.size === 0 && selected.length > 0)}
        onDiscard={() => changeDrafts([])}
        onSave={() =>
          void save(retry, retry ? attempt!.drafts : staged, retry ? failed : selected)
        }
      />
    </>
  );
}

function NoSelection({ theme, hasMachines }: { theme: PluginTheme; hasMachines: boolean }) {
  return (
    <Text style={{ color: roles(theme).muted, ...TEXT.sm }}>
      {hasMachines
        ? "Select a machine to see and change its model prices."
        : "Connect a machine to set model prices."}
    </Text>
  );
}

function ApplyTo({
  theme,
  targets,
  selectedIds,
  selected,
  disabled,
  onChange,
}: {
  readonly theme: PluginTheme;
  readonly targets: readonly TableTarget[];
  readonly selectedIds: ReadonlySet<string> | null;
  readonly selected: readonly TableTarget[];
  readonly disabled: boolean;
  readonly onChange: (ids: ReadonlySet<string> | null) => void;
}) {
  const role = roles(theme);
  const label = selectionLabel(selectedIds, selected);
  const toggle = (serverId: string) => {
    const next = new Set(selected.map((target) => target.serverId));
    if (next.has(serverId)) next.delete(serverId);
    else next.add(serverId);
    onChange(next.size === targets.length ? null : next);
  };
  return (
    <View
      style={{
        zIndex: 20,
        flexDirection: "row",
        flexWrap: "wrap",
        alignItems: "center",
        justifyContent: "space-between",
        gap: GAP.related,
      }}
    >
      <View style={{ flexDirection: "row", alignItems: "center", gap: GAP.related, minWidth: 0 }}>
        <Text style={{ color: role.foreground, ...TEXT.sm, fontWeight: WEIGHT.medium }}>
          Apply to
        </Text>
        <FilterMenu
          theme={theme}
          label={label}
          accessibilityLabel={`Apply to: ${label}`}
          outline
          disabled={disabled}
          all={{
            label: "All machines",
            checked: selectedIds === null,
            onPress: () => onChange(selectedIds === null ? new Set() : null),
          }}
          options={targets.map((target) => ({
            key: target.serverId,
            label: target.label,
            checked: selectedIds === null || selectedIds.has(target.serverId),
            detail: target.unavailable,
            onPress: () => toggle(target.serverId),
          }))}
        />
      </View>
      <Text style={{ color: role.muted, ...TEXT.xs }}>USD / million tokens</Text>
    </View>
  );
}

const TableBody = memo(function TableBody({
  theme,
  selected,
  models,
  drafts,
  attempted,
  ...rows
}: {
  readonly theme: PluginTheme;
  readonly selected: readonly TableTarget[];
  readonly models: readonly string[];
  readonly drafts: readonly PriceDraft[];
  readonly attempted: boolean;
  readonly errors: ReadonlyMap<string, string>;
  readonly awaitingPrice: ReadonlySet<string>;
  readonly locked: boolean;
  readonly onAdd: () => void;
  readonly onChange: (drafts: readonly PriceDraft[]) => void;
}) {
  const role = roles(theme);
  const shown = useMemo<readonly PriceDraft[]>(() => {
    const draftById = new Map<string, PriceDraft>();
    const newModels = new Set<string>();
    const newDrafts: PriceDraft[] = [];
    for (const draft of drafts) {
      draftById.set(draft.id, draft);
      if (draft.isNew) {
        newModels.add(draft.model.trim());
        newDrafts.push(draft);
      }
    }
    const existing: PriceDraft[] = [];
    for (const model of models) {
      if (attempted && newModels.has(model)) continue;
      const id = `model:${model}`;
      existing.push(
        draftById.get(id) ?? {
          id,
          model,
          isNew: false,
          values: {},
        },
      );
    }
    return [...existing, ...newDrafts];
  }, [drafts, models, attempted]);
  const empty = selected.some((target) => target.settings === null)
    ? "Some machine prices are unavailable."
    : "No custom prices or mappings. Add a row to set one.";
  return (
    <>
      <TableFrame theme={theme}>
        <TableHeader theme={theme} locked={rows.locked} onAdd={rows.onAdd} />
        {shown.length === 0 ? (
          <Text style={{ color: role.muted, ...TEXT.xs, textAlign: "center", padding: space(8) }}>
            {empty}
          </Text>
        ) : (
          <PriceRows theme={theme} selected={selected} rows={shown} drafts={drafts} {...rows} />
        )}
      </TableFrame>
      <Text style={{ color: role.muted, ...TEXT.xs }}>
        Blank cache rates use the input price. Enter 0 for free tokens. A mapped model’s usage
        counts as the model it maps to.
        {selected.length > 1
          ? " Mixed cells keep each machine’s rate until you edit them."
          : ""}
      </Text>
    </>
  );
});

/** T3's `min-w-180`. */
const TABLE_MIN_WIDTH = 720;

/** T3's table: as wide as the frame, never under its minimum; narrower frames scroll. */
function TableFrame({ theme, children }: { readonly theme: PluginTheme; children: ReactNode }) {
  const [frame, setFrame] = useState(0);
  return (
    <View
      onLayout={(event) => setFrame(event.nativeEvent.layout.width)}
      style={{
        minWidth: 0,
        overflow: "hidden",
        borderRadius: RADIUS.lg,
        borderWidth: 1,
        borderColor: roles(theme).border,
      }}
    >
      <ScrollView horizontal>
        <View style={{ width: Math.max(TABLE_MIN_WIDTH, frame - 2) }}>{children}</View>
      </ScrollView>
    </View>
  );
}

function SaveStatus({
  theme,
  attempt,
}: {
  readonly theme: PluginTheme;
  readonly attempt: Attempt;
}) {
  const role = roles(theme);
  return (
    <View accessibilityRole="none" role="status" style={{ gap: GAP.inline }}>
      {attempt.destinations.map((target) => {
        const result = attempt.results.get(target.serverId) ?? null;
        const failed = result !== null && result.status !== "saved";
        return (
          <View
            key={target.serverId}
            style={{ flexDirection: "row", justifyContent: "space-between", gap: GAP.group }}
          >
            <Text numberOfLines={1} style={{ color: role.muted, ...TEXT.xs, flexShrink: 1 }}>
              {target.label}
            </Text>
            <Text
              style={{
                color: failed ? role.destructive : role.muted,
                ...TEXT.xs,
                textAlign: "right",
              }}
            >
              {writeResultText(result)}
            </Text>
          </View>
        );
      })}
    </View>
  );
}

function Footer({
  theme,
  destination,
  hasChanges,
  failed,
  pending,
  canSave,
  onDiscard,
  onSave,
}: {
  readonly theme: PluginTheme;
  readonly destination: string;
  readonly hasChanges: boolean;
  readonly failed: boolean;
  readonly pending: boolean;
  readonly canSave: boolean;
  readonly onDiscard: () => void;
  readonly onSave: () => void;
}) {
  const saveLabel = pending ? "Saving…" : failed ? "Retry failed saves" : "Save changes";
  return (
    <DialogFooter>
      <Text style={{ color: roles(theme).muted, ...TEXT.xs, flex: 1 }}>
        {hasChanges ? `Changes apply to ${destination}` : ""}
      </Text>
      <View style={{ flexDirection: "row", alignItems: "center", gap: GAP.related }}>
        {hasChanges ? (
          <Button
            theme={theme}
            label={failed ? "Discard pending changes" : "Discard changes"}
            variant="ghost"
            disabled={pending}
            onPress={onDiscard}
          />
        ) : null}
        <Button
          theme={theme}
          label={saveLabel}
          accessibilityLabel={saveLabel}
          disabled={pending || !canSave}
          onPress={onSave}
        />
      </View>
    </DialogFooter>
  );
}
