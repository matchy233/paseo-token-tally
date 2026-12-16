import { english, type Translate } from "./translations.js";
import type { HistorySettings } from "../shared/historySettings.js";
import { type MachineWrite, machineWrite, type SettingsApi } from "./settingsApi.js";

/** What the history row's controls hold while the user edits them. */
export interface HistoryForm {
  readonly unlimited: boolean;
  readonly days: string;
}

export function historyForm(settings: HistorySettings): HistoryForm {
  return settings.retentionDays === null
    ? { unlimited: true, days: "" }
    : { unlimited: false, days: String(settings.retentionDays) };
}

export type ParsedHistory =
  | { readonly ok: true; readonly values: HistorySettings }
  | { readonly ok: false; readonly error: string };

export function parseHistoryForm(form: HistoryForm, t: Translate = english): ParsedHistory {
  if (form.unlimited) return { ok: true, values: { retentionDays: null } };
  const days = form.days.trim();
  if (!/^\d+$/.test(days) || Number(days) < 1) {
    return { ok: false, error: t("history.wholeDays") };
  }
  return { ok: true, values: { retentionDays: Number(days) } };
}

export function retentionText(retentionDays: number | null, t: Translate = english): string {
  if (retentionDays === null) return t("history.unlimited");
  return t("history.daysCount", { count: retentionDays });
}

export interface HistoryTarget {
  readonly serverId: string;
  readonly label: string;
  /** Why the machine cannot be read or written now; null when it can. */
  readonly unavailable: string | null;
}

/** Each machine, with the host status when it is not online. */
export function historyTargets(
  machines: readonly { serverId: string; label: string; status: string }[],
): HistoryTarget[] {
  return machines.map(({ serverId, label, status }) => ({
    serverId,
    label,
    unavailable: status === "online" ? null : status,
  }));
}

/** Writes against the revision read just before, so a concurrent save shows as a conflict. */
export async function saveHistory(
  api: SettingsApi<HistorySettings>,
  values: HistorySettings,
  t: Translate = english,
): Promise<MachineWrite> {
  const current = await api.read();
  if (current.status === "error") return { status: "failed", error: current.error };
  if (current.status === "invalid") {
    return {
      status: "failed",
      error: t("history.storedInvalidShort", { error: current.error }),
    };
  }
  return machineWrite(await api.write(current.revision, values));
}

export function historySettingsKey(serverId: string) {
  return ["history-settings", serverId] as const;
}
