// Ported from T3 Code (MIT, Copyright (c) 2026 T3 Tools Inc.)
// Source: apps/web/src/components/usage/usagePriceTable.ts, the draft checks and the save of
// UsagePriceOverrides.tsx, and usagePriceTargets.ts. Each machine is written whole against the
// revision it was read at, so its changes are worked out again from what it holds at save time.
import type { ModelPriceOverride, PriceSettings } from "../shared/priceSettings.js";
import { parsePriceForm, PRICE_FIELDS, type PriceForm, priceForm } from "./priceForm.js";
import {
  type PriceSettingsApi,
  removeAlias,
  removeOverride,
  setAlias,
  setOverride,
} from "./priceSettings.js";
import { type MachineWrite, machineWrite } from "./settingsApi.js";

export type PriceField = (typeof PRICE_FIELDS)[number]["key"];

/** A machine the table reads and writes; `settings` is null until its prices are loaded. */
export interface TableTarget {
  readonly serverId: string;
  readonly label: string;
  readonly settings: PriceSettings | null;
  readonly unavailable: string | null;
}

export interface PriceDraft {
  readonly id: string;
  readonly model: string;
  readonly isNew: boolean;
  readonly values: Partial<Pick<PriceForm, PriceField>>;
  /** Edited "Map to" model. Absent keeps each machine's mapping; blank removes it. */
  readonly alias?: string;
  readonly removed?: boolean;
}

/** `null` removes the model's custom price or mapping. */
export type TableChange =
  | { readonly model: string; readonly price: ModelPriceOverride | null }
  | { readonly model: string; readonly alias: string | null };

export interface Cell {
  readonly value: string;
  readonly placeholder: string;
}

const blank = (value: string | undefined) => (value ?? "").trim() === "";

export function isEmptyDraft(draft: PriceDraft): boolean {
  return (
    draft.isNew &&
    blank(draft.model) &&
    blank(draft.alias) &&
    Object.values(draft.values).every(blank)
  );
}

function modelPrice(settings: PriceSettings, model: string) {
  return Object.hasOwn(settings.priceOverrides, model) ? settings.priceOverrides[model] : undefined;
}

function modelAlias(settings: PriceSettings, model: string) {
  return Object.hasOwn(settings.modelAliases, model) ? settings.modelAliases[model] : undefined;
}

const UNAVAILABLE: Cell = { value: "", placeholder: "Unavailable" };
const MIXED: Cell = { value: "", placeholder: "Mixed" };

export function aliasCell(targets: readonly TableTarget[], model: string): Cell {
  if (targets.some((target) => target.settings === null)) return UNAVAILABLE;
  const values = targets.map((target) => modelAlias(target.settings!, model) ?? "");
  if (values.some((value) => value !== values[0])) return MIXED;
  return { value: values[0] ?? "", placeholder: "None" };
}

export function priceCell(targets: readonly TableTarget[], model: string, field: PriceField): Cell {
  if (targets.some((target) => target.settings === null)) return UNAVAILABLE;
  const values = targets.map((target) => {
    const price = modelPrice(target.settings!, model);
    return price ? priceForm(model, price)[field] : null;
  });
  if (values.some((value) => value !== values[0])) return MIXED;
  const optional = PRICE_FIELDS.find((entry) => entry.key === field)!.optional;
  const placeholder = optional ? "Input rate" : "0.00";
  return { value: values[0] ?? "", placeholder: values[0] === null ? "Automatic" : placeholder };
}

export function customModels(targets: readonly TableTarget[]): string[] {
  const models = targets.flatMap(({ settings }) =>
    settings
      ? [...Object.keys(settings.priceOverrides), ...Object.keys(settings.modelAliases)]
      : [],
  );
  return [...new Set(models)].sort();
}

const MODEL_REQUIRED = "Enter a model ID.";

function priceError(form: PriceForm, label: string): string {
  if (form.model.trim() === "") return MODEL_REQUIRED;
  const missing = PRICE_FIELDS.find((field) => !field.optional && blank(form[field.key]));
  return missing
    ? `${missing.label} is required on ${label}.`
    : "Use non-negative numbers for prices.";
}

type Plan = { readonly changes: TableChange[]; readonly errors: Map<string, string> };

function aliasRow(
  settings: PriceSettings,
  label: string,
  draft: PriceDraft,
  alias: string,
  plan: Plan,
) {
  const model = draft.model.trim();
  if (draft.alias === undefined && Object.keys(draft.values).length > 0) {
    plan.errors.set(
      draft.id,
      `${label} maps this model. Remove it from "Apply to" or clear its mapping first.`,
    );
  } else if (model === "") plan.errors.set(draft.id, MODEL_REQUIRED);
  else if (alias === model) plan.errors.set(draft.id, "Map to a different model.");
  else {
    if (alias !== modelAlias(settings, model)) plan.changes.push({ model, alias });
    if (modelPrice(settings, model)) plan.changes.push({ model, price: null });
  }
}

function priceRow(settings: PriceSettings, label: string, draft: PriceDraft, plan: Plan) {
  const model = draft.model.trim();
  const mapped = modelAlias(settings, model) !== undefined;
  if (mapped) plan.changes.push({ model, alias: null });
  // A saved row cleared on a machine that prices the model automatically leaves it automatic.
  const automatic = !modelPrice(settings, model) && Object.values(draft.values).every(blank);
  if (automatic && (mapped || !draft.isNew)) return;
  const original = priceForm(model, modelPrice(settings, model));
  const form = { ...original, ...draft.values };
  const parsed = parsePriceForm(form);
  if (!parsed.ok) {
    plan.errors.set(draft.id, priceError(form, label));
    return;
  }
  const next = priceForm(model, parsed.price);
  if (PRICE_FIELDS.some((field) => original[field.key] !== next[field.key])) {
    plan.changes.push({ model, price: parsed.price });
  }
}

function draftChanges(settings: PriceSettings, label: string, draft: PriceDraft, plan: Plan) {
  const model = draft.model.trim();
  if (draft.removed) {
    if (modelPrice(settings, model)) plan.changes.push({ model, price: null });
    if (modelAlias(settings, model) !== undefined) plan.changes.push({ model, alias: null });
    return;
  }
  const alias = (draft.alias ?? modelAlias(settings, model) ?? "").trim();
  if (alias !== "") aliasRow(settings, label, draft, alias, plan);
  else priceRow(settings, label, draft, plan);
}

/** Checks the final batch, so clearing a mapping and reversing it in one save stays valid. */
function cycleErrors(
  settings: PriceSettings,
  label: string,
  drafts: readonly PriceDraft[],
  plan: Plan,
) {
  const aliases = new Map(Object.entries(applyTableChanges(settings, plan.changes).modelAliases));
  for (const draft of drafts) {
    if (draft.removed || plan.errors.has(draft.id)) continue;
    let model = draft.model.trim();
    const seen = new Set<string>();
    while (aliases.has(model)) {
      if (seen.has(model)) {
        plan.errors.set(draft.id, `Model mappings cannot form a cycle on ${label}.`);
        break;
      }
      seen.add(model);
      model = aliases.get(model)!;
    }
  }
}

export function tableChanges(
  target: { readonly label: string; readonly settings: PriceSettings | null },
  drafts: readonly PriceDraft[],
): Plan {
  const plan: Plan = { changes: [], errors: new Map() };
  const settings = target.settings!;
  for (const draft of drafts) {
    if (!isEmptyDraft(draft)) draftChanges(settings, target.label, draft, plan);
  }
  cycleErrors(settings, target.label, drafts, plan);
  return plan;
}

export function tableErrors(
  targets: readonly TableTarget[],
  drafts: readonly PriceDraft[],
): Map<string, string> {
  return new Map(
    targets
      .filter((target) => target.unavailable === null && target.settings !== null)
      .flatMap((target) => [...tableChanges(target, drafts).errors]),
  );
}

export function applyTableChanges(
  settings: PriceSettings,
  changes: readonly TableChange[],
): PriceSettings {
  return changes.reduce((next, change) => {
    if ("price" in change) {
      return change.price === null
        ? removeOverride(next, change.model)
        : setOverride(next, change.model, change.price);
    }
    return change.alias === null
      ? removeAlias(next, change.model)
      : setAlias(next, change.model, change.alias);
  }, settings);
}

/** The table opened for `model` starts with a new row for it, unless a selected machine has one. */
export function initialDrafts(
  model: string | undefined,
  selected: readonly TableTarget[],
): PriceDraft[] {
  if (model === undefined || customModels(selected).includes(model)) return [];
  return [{ id: "new:initial", model, isNew: true, values: {} }];
}

/** A new row with a model ID but no price or mapping yet, as `Set price` opens the table with. */
function isModelOnlyDraft(draft: PriceDraft): boolean {
  return (
    draft.isNew &&
    !blank(draft.model) &&
    blank(draft.alias) &&
    Object.values(draft.values).every(blank)
  );
}

/** Typed prices and mappings belong to the machines they were typed for, so those stay fixed. */
export function locksTargets(drafts: readonly PriceDraft[]): boolean {
  return drafts.some((draft) => !isEmptyDraft(draft) && !isModelOnlyDraft(draft));
}

/**
 * After the machines change, a model-only row gives way to the model's saved row on machines that
 * list it, and the row for the model the table was opened for comes back where none lists it.
 */
export function retargetDrafts(
  drafts: readonly PriceDraft[],
  model: string | undefined,
  selected: readonly TableTarget[],
): PriceDraft[] {
  const listed = new Set(customModels(selected));
  const kept = drafts.filter((draft) => !(isModelOnlyDraft(draft) && listed.has(draft.model.trim())));
  if (kept.some((draft) => draft.model.trim() === model)) return kept;
  return [...initialDrafts(model, selected), ...kept];
}

/**
 * New rows still block Save, but show a price error only once a price or mapping is typed: those
 * rows come back in `awaitingPrice`. A duplicate model is only flagged before a save attempt.
 */
export function draftErrors(
  errors: ReadonlyMap<string, string>,
  drafts: readonly PriceDraft[],
  models: readonly string[],
  attempted: boolean,
): { errors: Map<string, string>; awaitingPrice: Set<string> } {
  const next = new Map(errors);
  const awaitingPrice = new Set<string>();
  for (const draft of drafts) {
    if (!draft.isNew || isEmptyDraft(draft)) continue;
    const model = draft.model.trim();
    const duplicate =
      models.includes(model) ||
      drafts.some((other) => other.id !== draft.id && other.model.trim() === model);
    if (model === "") next.set(draft.id, MODEL_REQUIRED);
    else if (!attempted && duplicate) {
      next.set(draft.id, "This model already has a row. Edit its prices there.");
    } else if (blank(draft.alias) && Object.values(draft.values).every(blank)) {
      awaitingPrice.add(draft.id);
    }
  }
  return { errors: next, awaitingPrice };
}

interface Destination {
  readonly serverId: string;
  readonly label: string;
  readonly api: PriceSettingsApi;
  /** Why the machine cannot take a write now; it then fails without being read. */
  readonly unavailable?: string | null;
}

async function writeMachine(
  { label, api, unavailable }: Destination,
  drafts: readonly PriceDraft[],
): Promise<MachineWrite> {
  if (unavailable) return { status: "failed", error: unavailable };
  const read = await api.read();
  if (read.status === "error") return { status: "failed", error: read.error };
  if (read.status === "invalid") {
    return { status: "failed", error: `its stored prices are invalid: ${read.error}` };
  }
  const plan = tableChanges({ label, settings: read.values }, drafts);
  const [error] = plan.errors.values();
  if (error !== undefined) return { status: "failed", error };
  // Every planned change differs from what the machine holds, so no change means nothing to write.
  if (plan.changes.length === 0) return { status: "saved" };
  return machineWrite(await api.write(read.revision, applyTableChanges(read.values, plan.changes)));
}

/** Machines settle on their own; one failure never hides another machine's result. */
export async function writeTable(
  destinations: readonly Destination[],
  drafts: readonly PriceDraft[],
  onResult?: (serverId: string, result: MachineWrite) => void,
): Promise<Map<string, MachineWrite>> {
  const results = new Map<string, MachineWrite>();
  await Promise.all(
    destinations.map(async (destination) => {
      const result = await writeMachine(destination, drafts);
      results.set(destination.serverId, result);
      onResult?.(destination.serverId, result);
    }),
  );
  return new Map(destinations.map(({ serverId }) => [serverId, results.get(serverId)!]));
}

function withDraft(drafts: readonly PriceDraft[], draft: PriceDraft): PriceDraft[] {
  return drafts.some((entry) => entry.id === draft.id)
    ? drafts.map((entry) => (entry.id === draft.id ? draft : entry))
    : [...drafts, draft];
}

/** A saved row whose edits all match what is saved is no longer a draft. */
function withOrWithout(drafts: readonly PriceDraft[], draft: PriceDraft): PriceDraft[] {
  if (!draft.isNew && Object.keys(draft.values).length === 0 && draft.alias === undefined) {
    return drafts.filter((entry) => entry.id !== draft.id);
  }
  return withDraft(drafts, draft);
}

function matchesSaved(row: PriceDraft, cell: Cell, value: string): boolean {
  return !row.isNew && cell !== MIXED && cell !== UNAVAILABLE && value === cell.value;
}

export function editCell(
  drafts: readonly PriceDraft[],
  selected: readonly TableTarget[],
  row: PriceDraft,
  field: PriceField,
  value: string,
): PriceDraft[] {
  const values = { ...row.values, [field]: value };
  if (matchesSaved(row, priceCell(selected, row.model, field), value)) delete values[field];
  return withOrWithout(drafts, { ...row, values });
}

export function editAlias(
  drafts: readonly PriceDraft[],
  selected: readonly TableTarget[],
  row: PriceDraft,
  value: string,
): PriceDraft[] {
  const { alias: _alias, ...rest } = row;
  if (!matchesSaved(row, aliasCell(selected, row.model), value)) {
    return withOrWithout(drafts, { ...rest, alias: value });
  }
  // A restored mapping hides the price inputs, so their typed values go too.
  return withOrWithout(drafts, { ...rest, values: value === "" ? rest.values : {} });
}

/** New rows go away; saved rows toggle between their prices and automatic pricing. */
export function toggleRow(drafts: readonly PriceDraft[], row: PriceDraft): PriceDraft[] {
  if (row.isNew) return drafts.filter((entry) => entry.id !== row.id);
  if (row.removed) return withOrWithout(drafts, { ...row, removed: false });
  return withDraft(drafts, { ...row, removed: true });
}

export function editModel(
  drafts: readonly PriceDraft[],
  row: PriceDraft,
  model: string,
): PriceDraft[] {
  return withDraft(drafts, { ...row, model });
}

/** One press of Save: the rows it wrote and each machine's result, null while it is answering. */
export interface Attempt {
  readonly drafts: readonly PriceDraft[];
  readonly destinations: readonly TableTarget[];
  readonly results: ReadonlyMap<string, MachineWrite | null>;
}

export function failedTargets(attempt: Attempt | null): TableTarget[] {
  if (attempt === null) return [];
  return attempt.destinations.filter(
    (target) => attempt.results.get(target.serverId)?.status === "failed",
  );
}

/** A retry keeps the first attempt's machines and results, and waits again on the failed ones. */
export function startAttempt(
  previous: Attempt | null,
  retry: boolean,
  drafts: readonly PriceDraft[],
  destinations: readonly TableTarget[],
): Attempt {
  const kept = retry ? previous : null;
  return {
    drafts,
    destinations: kept ? kept.destinations : destinations,
    results: new Map([
      ...(kept ? kept.results : []),
      ...destinations.map((target) => [target.serverId, null] as const),
    ]),
  };
}

export function withResult(
  attempt: Attempt | null,
  serverId: string,
  result: MachineWrite,
): Attempt | null {
  return attempt && { ...attempt, results: new Map(attempt.results).set(serverId, result) };
}

export function destinationLabel(selected: readonly TableTarget[]): string {
  return selected.length === 1 ? selected[0]!.label : `${selected.length} machines`;
}

/** What the Apply to menu shows: every machine, or the picked ones. */
export function selectionLabel(
  selectedIds: ReadonlySet<string> | null,
  selected: readonly TableTarget[],
): string {
  return selectedIds === null ? "All machines" : destinationLabel(selected);
}

/** The machines the table offers, each with the prices it holds once they are read. */
export function tableTargets(
  targets: readonly { serverId: string; label: string; unavailable: string | null }[],
  machines: readonly { serverId: string; settings: PriceSettings }[],
): TableTarget[] {
  return targets.map((target) => {
    const settings = machines.find((entry) => entry.serverId === target.serverId)?.settings ?? null;
    const unavailable = target.unavailable ?? (settings === null ? "Prices not loaded" : null);
    return { ...target, settings, unavailable };
  });
}

export function rowActionLabel(row: PriceDraft): string {
  if (row.removed) return `Undo reset for ${row.model}`;
  return row.isNew ? "Remove new model" : `Reset price for ${row.model} to automatic`;
}
