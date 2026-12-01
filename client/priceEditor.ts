// Ported from T3 Code (MIT, Copyright (c) 2026 T3 Tools Inc.)
// Source: apps/web/src/components/usage/usagePriceTargets.ts and the destination and row logic of
// UsagePriceOverrides.tsx. Each machine is read and written whole against its own revision.
import type { ModelPriceOverride, PriceSettings } from "../shared/priceSettings.js";
import type { HostUsage } from "./hosts.js";
import { HOST_STATE_TEXT } from "./machines.js";
import {
  type PriceForm,
  type PriceFormError,
  parseAliasForm,
  parsePriceForm,
  priceForm,
  PRICE_FIELDS,
} from "./priceForm.js";
import {
  type PriceSettingsApi,
  type PriceSettingsReadResult,
  type PriceSettingsWriteResult,
  removeAlias,
  removeOverride,
  setAlias,
  setOverride,
} from "./priceSettings.js";

export interface PriceTarget {
  readonly serverId: string;
  readonly label: string;
  /** Why this machine cannot take a write now, or null. */
  readonly unavailable: string | null;
}

function unwritable(state: HostUsage["state"]): string | null {
  return state === "offline" || state === "not-installed" || state === "incompatible"
    ? HOST_STATE_TEXT[state]
    : null;
}

/** `hosts` are the machines the screen shows, in display order. */
export function priceTargets(
  hosts: readonly HostUsage[],
  reachable: (serverId: string) => boolean,
): PriceTarget[] {
  return hosts
    .filter((host) => reachable(host.serverId))
    .map(({ serverId, label, state }) => ({ serverId, label, unavailable: unwritable(state) }));
}

export function writeDestinations(
  targets: readonly PriceTarget[],
  unticked: ReadonlySet<string>,
): PriceTarget[] {
  return targets.filter((target) => target.unavailable === null && !unticked.has(target.serverId));
}

export type RateValue =
  | { readonly kind: "price"; readonly price: ModelPriceOverride }
  | { readonly kind: "alias"; readonly target: string };

export type PriceChange =
  | { readonly kind: "price"; readonly model: string; readonly price: ModelPriceOverride }
  | { readonly kind: "alias"; readonly model: string; readonly target: string }
  | { readonly kind: "remove"; readonly model: string };

/** A model has a price or a mapping, never both: the server would let the price win. */
export function applyChange(settings: PriceSettings, change: PriceChange): PriceSettings {
  if (change.kind === "price") {
    return setOverride(removeAlias(settings, change.model), change.model, change.price);
  }
  if (change.kind === "alias") {
    return setAlias(removeOverride(settings, change.model), change.model, change.target);
  }
  return removeAlias(removeOverride(settings, change.model), change.model);
}

export type MachineWrite =
  | { readonly status: "saved" }
  | { readonly status: "conflict"; readonly error: string }
  | { readonly status: "failed"; readonly error: string };

function canonical(value: unknown): unknown {
  if (value === null || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, entry]) => [key, canonical(entry)]),
  );
}

const sameSettings = (left: PriceSettings, right: PriceSettings) =>
  JSON.stringify(canonical(left)) === JSON.stringify(canonical(right));

async function writeMachine(api: PriceSettingsApi, change: PriceChange): Promise<MachineWrite> {
  const read = await api.read();
  if (read.status === "error") return { status: "failed", error: read.error };
  if (read.status === "invalid") {
    return { status: "failed", error: `its stored prices are invalid: ${read.error}` };
  }
  const next = applyChange(read.values, change);
  if (sameSettings(next, read.values)) return { status: "saved" };
  return machineWrite(await api.write(read.revision, next));
}

function machineWrite(written: PriceSettingsWriteResult): MachineWrite {
  if (written.status === "saved") return { status: "saved" };
  if (written.status === "conflict") return { status: "conflict", error: written.error };
  return { status: "failed", error: written.error };
}

/** Puts back the defaults on a machine whose stored prices no longer parse. */
export async function resetMachine(api: PriceSettingsApi, revision: string): Promise<MachineWrite> {
  return machineWrite(await api.reset(revision));
}

export function resetResultText(result: MachineWrite | null): string {
  return resultText(result, { pending: "Resetting…", done: "Reset.", failed: "Not reset" });
}

/** Machines settle on their own; one failure never hides another machine's result. */
export async function writeMachines(
  destinations: readonly { readonly serverId: string; readonly api: PriceSettingsApi }[],
  change: PriceChange,
  onResult?: (serverId: string, result: MachineWrite) => void,
): Promise<Map<string, MachineWrite>> {
  const results = new Map<string, MachineWrite>();
  await Promise.all(
    destinations.map(async ({ serverId, api }) => {
      const result = await writeMachine(api, change);
      results.set(serverId, result);
      onResult?.(serverId, result);
    }),
  );
  return new Map(destinations.map(({ serverId }) => [serverId, results.get(serverId)!]));
}

export function writeResultText(result: MachineWrite | null): string {
  return resultText(result, { pending: "Saving…", done: "Saved", failed: "Not saved" });
}

function resultText(
  result: MachineWrite | null,
  words: { readonly pending: string; readonly done: string; readonly failed: string },
): string {
  if (result === null) return words.pending;
  if (result.status === "saved") return words.done;
  if (result.status === "conflict") {
    return `${words.failed} · changed elsewhere at the same time, try again`;
  }
  return `${words.failed} · ${result.error}`;
}

export interface SaveSummary {
  readonly tone: "pending" | "success" | "partial" | "failed";
  readonly text: string;
}

export function saveSummary(
  results: readonly { readonly label: string; readonly result: MachineWrite | null }[],
): SaveSummary {
  const saved: string[] = [];
  const failed: string[] = [];
  for (const { label, result } of results) {
    if (result === null) return { tone: "pending", text: "Saving…" };
    (result.status === "saved" ? saved : failed).push(label);
  }
  if (failed.length === 0) {
    return {
      tone: "success",
      text: saved.length === 1 ? `Saved on ${saved[0]}.` : `Saved on all ${saved.length} machines.`,
    };
  }
  const notSaved = `Not saved on ${failed.join(", ")}.`;
  if (saved.length === 0) return { tone: "failed", text: notSaved };
  return { tone: "partial", text: `Saved on ${saved.join(", ")}. ${notSaved}` };
}

export interface MachineSettings {
  readonly serverId: string;
  readonly label: string;
  readonly settings: PriceSettings;
}

export interface CustomRow {
  readonly model: string;
  /** Each distinct value across the machines, with the machines that hold it. */
  readonly values: readonly { readonly value: RateValue; readonly machines: readonly string[] }[];
}

function machineValues(settings: PriceSettings): [string, RateValue][] {
  return [
    ...Object.entries(settings.priceOverrides).map(
      ([model, price]): [string, RateValue] => [model, { kind: "price", price }],
    ),
    ...Object.entries(settings.modelAliases).map(
      ([model, target]): [string, RateValue] => [model, { kind: "alias", target }],
    ),
  ];
}

export function customRows(machines: readonly MachineSettings[]): CustomRow[] {
  const rows = new Map<string, Map<string, { value: RateValue; machines: string[] }>>();
  for (const { label, settings } of machines) {
    for (const [model, value] of machineValues(settings)) {
      const values = rows.get(model) ?? new Map();
      rows.set(model, values);
      const key = JSON.stringify(canonical(value));
      const entry = values.get(key) ?? { value, machines: [] };
      values.set(key, entry);
      entry.machines.push(label);
    }
  }
  return [...rows]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([model, values]) => ({ model, values: [...values.values()] }));
}

export function rateText(value: RateValue): string {
  if (value.kind === "alias") return `Counted as ${value.target}`;
  return PRICE_FIELDS.flatMap((field) => {
    const rate = value.price[field.key];
    return rate === undefined ? [] : [`${SHORT_LABEL[field.key]} $${rate}`];
  }).join(" · ");
}

const SHORT_LABEL: Record<(typeof PRICE_FIELDS)[number]["key"], string> = {
  inputCostPerMillionTokens: "In",
  outputCostPerMillionTokens: "Out",
  cacheReadCostPerMillionTokens: "Cache read",
  cacheWriteCostPerMillionTokens: "Cache write",
};

export interface EditorForm {
  readonly mode: "price" | "alias";
  readonly price: PriceForm;
  readonly target: string;
}

/** The form for `model`, filled with the first saved value among the rows. */
export function editorForm(model: string, rows: readonly CustomRow[]): EditorForm {
  const saved = rows.find((row) => row.model === model)?.values[0]?.value;
  if (saved?.kind === "alias") {
    return { mode: "alias", price: priceForm(model), target: saved.target };
  }
  return { mode: "price", price: priceForm(model, saved?.price), target: "" };
}

export type EditorErrors = Partial<Record<keyof PriceForm | "target", string>>;

const PRICE_ERROR_TEXT: Record<PriceFormError, string> = {
  required: "Required.",
  invalid: "Enter a number of 0 or more.",
};

const MODEL_REQUIRED = "Enter a model ID.";

export function changeFromForm(
  form: EditorForm,
): { ok: true; change: PriceChange } | { ok: false; errors: EditorErrors } {
  if (form.mode === "alias") {
    const parsed = parseAliasForm({ model: form.price.model, target: form.target });
    if (parsed.ok) {
      return { ok: true, change: { kind: "alias", model: parsed.model, target: parsed.target } };
    }
    const errors: EditorErrors = {};
    if (parsed.errors.model) errors.model = MODEL_REQUIRED;
    if (parsed.errors.target === "same") errors.target = "Map to a different model.";
    else if (parsed.errors.target) errors.target = "Enter the model to count it as.";
    return { ok: false, errors };
  }
  const parsed = parsePriceForm(form.price);
  if (parsed.ok) {
    return { ok: true, change: { kind: "price", model: parsed.model, price: parsed.price } };
  }
  const errors: EditorErrors = Object.fromEntries(
    Object.entries(parsed.errors).map(([key, error]) => [key, PRICE_ERROR_TEXT[error]]),
  );
  if (parsed.errors.model) errors.model = MODEL_REQUIRED;
  return { ok: false, errors };
}

/** One line per shown machine that ignored its custom prices; see `PricingInfo.overridesError`. */
export function overrideNotices(hosts: readonly HostUsage[]): string[] {
  return hosts.flatMap((host) => {
    const error = host.summary?.pricing.overridesError;
    if (error === undefined) return [];
    return hosts.length > 1
      ? [`${host.label} ignored its custom prices: ${error}`]
      : [`Custom prices ignored: ${error}`];
  });
}

/** Why a machine's saved prices are missing from the list, or null. */
export function readProblem(
  target: PriceTarget,
  read: PriceSettingsReadResult | undefined,
  error: unknown,
): string | null {
  if (error) return `${target.label}: could not read prices · ${String(error)}`;
  if (read?.status === "error") return `${target.label}: could not read prices · ${read.error}`;
  if (read?.status === "invalid") {
    return `${target.label}: stored prices are invalid · ${read.error}`;
  }
  return null;
}

export function retryTargets(
  destinations: readonly PriceTarget[],
  results: ReadonlyMap<string, MachineWrite | null>,
): PriceTarget[] {
  return destinations.filter((target) => results.get(target.serverId)?.status !== "saved");
}

/** A machine whose stored prices no longer parse, and the revision a reset must name. */
export interface InvalidMachine {
  readonly serverId: string;
  readonly label: string;
  readonly revision: string;
}

export interface MachineRead {
  readonly data: PriceSettingsReadResult | undefined;
  readonly error: unknown;
  readonly isLoading: boolean;
}

/** `reads` follow `targets` index for index. */
export function machineReads(targets: readonly PriceTarget[], reads: readonly MachineRead[]) {
  const machines: MachineSettings[] = [];
  const problems: string[] = [];
  const invalid: InvalidMachine[] = [];
  reads.forEach((read, index) => {
    const { serverId, label } = targets[index]!;
    if (read.data?.status === "ready") machines.push({ serverId, label, settings: read.data.values });
    if (read.data?.status === "invalid") {
      invalid.push({ serverId, label, revision: read.data.revision });
    }
    const problem = readProblem(targets[index]!, read.data, read.error);
    if (problem) problems.push(problem);
  });
  return { machines, problems, invalid, loading: reads.some((read) => read.isLoading) };
}
