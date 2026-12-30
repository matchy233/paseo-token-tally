// Ported from T3 Code (MIT, Copyright (c) 2026 T3 Tools Inc.)
// Source: apps/web/src/components/usage/UsagePriceOverrides.tsx (the custom model prices dialog).
import type { PluginTheme } from "@getpaseo/plugin";
import { useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { ActivityIndicator, Text, View } from "react-native";
import { PriceSettings } from "../shared/priceSettings.js";
import { Dialog, DialogFooter, DialogPanel } from "./Dialog.js";
import type { SettingsTarget } from "./machines.js";
import { FilterMenu } from "./menu.js";
import {
  applyDrafts,
  customModels,
  initialDrafts,
  isEmptyDraft,
  locksMachine,
  type PriceDraft,
  retargetDrafts,
  rowErrors,
  tableRows,
  withRow,
} from "./priceTable.js";
import { PriceTable, TABLE_MIN_WIDTH } from "./PriceTableRows.js";
import { ResetInvalid } from "./ResetInvalid.js";
import { GAP, roles, space } from "./scale.js";
import { resultText, type WriteResult } from "./settingsApi.js";
import { font, row, spread } from "./style.js";
import { Button } from "./ui.js";
import { settingsKey, useHostSettings } from "./useHostSettings.js";
import { usageSummaryKey } from "./useMachineUsage.js";

/** What "Apply to" says: every machine, the one the screen shows, or none. */
export type PriceSelection = "all" | "shown" | "none";

export function PriceEditor({
  theme,
  target,
  initialSelection,
  initialModel,
  onClose,
}: {
  readonly theme: PluginTheme;
  /** Undefined on a page that reaches no machine's settings. */
  readonly target: SettingsTarget | undefined;
  readonly initialSelection: PriceSelection;
  readonly initialModel: string | undefined;
  readonly onClose: () => void;
}) {
  const client = useQueryClient();
  const { stored, loading, save, reset } = useHostSettings(
    "prices",
    PriceSettings,
    target?.serverId,
    { enabled: target?.unavailable === null },
  );
  // The dialog draws its content anew when it turns into a sheet, so what was typed is kept here.
  const [selection, setSelection] = useState(initialSelection);
  const [typed, setTyped] = useState<readonly PriceDraft[]>();
  // undefined: nothing saved since the last edit; null: a save is running. A save that found the
  // prices `unread` was no attempt: the rows have yet to be checked against them.
  const [result, setResult] = useState<
    (WriteResult & { readonly unread?: boolean }) | null | undefined
  >();
  const added = useRef(0);

  const settings = stored?.status === "ready" ? stored.values : null;
  const unavailable = target?.unavailable ?? (settings ? null : "Prices not loaded");
  const selected = selection === "none" ? undefined : target;
  const saved = selected ? settings : null;
  const drafts = typed ?? initialDrafts(initialModel, saved);
  const staged = drafts.filter((draft) => !isEmptyDraft(draft));
  const models = customModels(saved);
  const attempted = result !== undefined && !result?.unread;
  const pending = result === null;
  const refused = result && result.status !== "saved" ? result : null;
  const retry = attempted && refused !== null && refused.status !== "conflict";
  const planned =
    selected && saved && unavailable === null
      ? applyDrafts(saved, staged, selected.label).errors
      : new Map<string, string>();
  const errors = rowErrors(planned, drafts, models, attempted);

  const change = (next: readonly PriceDraft[]) => {
    setTyped(next);
    setResult(undefined);
  };
  const pick = (next: PriceSelection) => {
    setSelection(next);
    change(retargetDrafts(drafts, initialModel, target && next !== "none" ? settings : null));
  };
  const reload = () => {
    if (!target) return;
    void client.invalidateQueries({ queryKey: settingsKey("prices", target.serverId) });
    void client.invalidateQueries({ queryKey: usageSummaryKey(target.serverId) });
  };
  const submit = async () => {
    if (!selected) return;
    setResult(null);
    const written =
      unavailable === null || retry
        ? await save((values) => {
            const { next, errors } = applyDrafts(values, staged, selected.label);
            const [error] = errors.values();
            return error ?? next;
          }, "prices are")
        : ({ status: "error", error: unavailable, unread: true } as const);
    setResult(written);
    if (written.status === "saved") setTyped([]);
    reload();
  };

  const role = roles(theme);
  const machines = selection === "all" ? "All machines" : (selected?.label ?? "0 machines");
  const saveLabel = pending ? "Saving…" : retry ? "Retry failed saves" : "Save changes";
  return (
    <Dialog
      theme={theme}
      title="Custom model prices"
      description="Prices and mappings apply to all past and future usage on the machines you select."
      maxWidth={896}
      overlayFrom={TABLE_MIN_WIDTH + 2 * (space(4) + space(6)) + 2}
      onClose={() => {
        if (!pending) onClose();
      }}
    >
      <DialogPanel beforeFooter={!loading}>
        {target && stored && stored.status !== "ready" ? (
          <Text style={font(role.destructive, "xs")}>
            {`${target.label}: ${stored.status === "error" ? "could not read prices" : "stored prices are invalid"} · ${stored.error}`}
          </Text>
        ) : null}
        {target && stored?.status === "invalid" ? (
          <ResetInvalid
            theme={theme}
            machine={target.label}
            label={`Reset prices on ${target.label}`}
            warning={`This deletes every custom price and mapping stored on ${target.label}.`}
            disabled={pending}
            reset={() => reset(stored.revision)}
            onReset={reload}
          />
        ) : null}
        {loading ? (
          <ActivityIndicator accessibilityLabel="Loading prices" color={role.muted} />
        ) : (
          <>
            <View style={spread(GAP.related, { zIndex: 20, flexWrap: "wrap" })}>
              <View style={row(GAP.related)}>
                <Text style={font(role.foreground, "sm", "medium")}>Apply to</Text>
                <FilterMenu
                  theme={theme}
                  label={machines}
                  accessibilityLabel={`Apply to: ${machines}`}
                  outline
                  disabled={pending || locksMachine(drafts)}
                  all={{
                    label: "All machines",
                    checked: selection === "all",
                    onPress: () => pick(selection === "all" ? "none" : "all"),
                  }}
                  options={(target ? [target] : []).map(({ serverId, label }) => ({
                    key: serverId,
                    label,
                    checked: selection !== "none",
                    detail: unavailable,
                    onPress: () => pick(selection === "none" ? "all" : "none"),
                  }))}
                />
              </View>
              <Text style={font(role.muted, "xs")}>USD / million tokens</Text>
            </View>
            {selected ? (
              <PriceTable
                theme={theme}
                rows={tableRows(models, drafts, attempted)}
                saved={saved}
                errors={errors}
                locked={pending || retry}
                onAdd={() => {
                  const id = `new:${added.current++}`;
                  change([...drafts, { id, model: "", isNew: true, values: {} }]);
                }}
                onEdit={(next) => change(withRow(drafts, next))}
                onRemove={(draft) => change(drafts.filter(({ id }) => id !== draft.id))}
              />
            ) : (
              <Text style={font(role.muted, "sm")}>
                {target
                  ? "Select a machine to see and change its model prices."
                  : "Connect a machine to set model prices."}
              </Text>
            )}
            {selected && result !== undefined ? (
              <View
                role="status"
                style={{ flexDirection: "row", justifyContent: "space-between", gap: GAP.group }}
              >
                <Text
                  numberOfLines={1}
                  style={font(role.muted, "xs", undefined, { flexShrink: 1 })}
                >
                  {selected.label}
                </Text>
                <Text
                  style={font(refused ? role.destructive : role.muted, "xs", undefined, {
                    textAlign: "right",
                  })}
                >
                  {result ? resultText(result, "Not saved") : "Saving…"}
                </Text>
              </View>
            ) : null}
          </>
        )}
      </DialogPanel>
      {loading ? null : (
        <DialogFooter>
          <Text style={font(role.muted, "xs", undefined, { flex: 1 })}>
            {staged.length > 0 ? `Changes apply to ${selected?.label ?? "0 machines"}` : ""}
          </Text>
          <View style={row(GAP.related)}>
            {staged.length > 0 ? (
              <Button
                theme={theme}
                label={retry ? "Discard pending changes" : "Discard changes"}
                variant="ghost"
                disabled={pending}
                onPress={() => change([])}
              />
            ) : null}
            <Button
              theme={theme}
              label={saveLabel}
              disabled={pending || !(retry || (selected && staged.length > 0 && errors.size === 0))}
              onPress={() => void submit()}
            />
          </View>
        </DialogFooter>
      )}
    </Dialog>
  );
}
