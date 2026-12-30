// Ported from T3 Code (MIT, Copyright (c) 2026 T3 Tools Inc.)
// Source: apps/web/src/components/usage/usagePriceTable.ts, usagePriceForm.ts and the draft checks of
// UsagePriceOverrides.tsx, for the one machine whose settings a screen can reach.
import { ModelPriceOverride, type PriceSettings } from "../shared/priceSettings.js";

export const PRICE_FIELDS = [
  { key: "inputCostPerMillionTokens", label: "Input", optional: false },
  { key: "outputCostPerMillionTokens", label: "Output", optional: false },
  { key: "cacheReadCostPerMillionTokens", label: "Cache read", optional: true },
  { key: "cacheWriteCostPerMillionTokens", label: "Cache write", optional: true },
] as const;

export type PriceField = (typeof PRICE_FIELDS)[number]["key"];

/** A row with what was typed into it. A save keeps the rest as the machine has it by then. */
export interface PriceDraft {
  readonly id: string;
  readonly model: string;
  readonly isNew: boolean;
  readonly values: Partial<Record<PriceField, string>>;
  /** Edited "Map to" model. Absent keeps the saved mapping; blank removes it. */
  readonly alias?: string;
  readonly removed?: boolean;
}

const blank = (text = "") => text.trim() === "";
const hasPrices = ({ values }: PriceDraft) => Object.values(values).some((text) => !blank(text));

/** A new row without a price or mapping yet; `Set price` opens the table with one for its model. */
const isUnpriced = (draft: PriceDraft) => draft.isNew && blank(draft.alias) && !hasPrices(draft);
export const isEmptyDraft = (draft: PriceDraft) => isUnpriced(draft) && blank(draft.model);

/** Typed prices and mappings belong to the machine they were typed for, so it stays selected. */
export const locksMachine = (drafts: readonly PriceDraft[]) => !drafts.every(isUnpriced);

/** The entry of a model, whose ID may also be the name of something every object inherits. */
export const entryOf = <Value>(record: Readonly<Record<string, Value>>, model: string) =>
  Object.hasOwn(record, model) ? record[model] : undefined;

function withEntry<Value>(record: Record<string, Value>, model: string, value: Value | undefined) {
  const others = Object.entries(record).filter(([key]) => key !== model);
  return Object.fromEntries(value === undefined ? others : [...others, [model, value]]);
}

export function customModels(settings: PriceSettings | null): string[] {
  const { priceOverrides = {}, modelAliases = {} } = settings ?? {};
  return [...new Set([...Object.keys(priceOverrides), ...Object.keys(modelAliases)])].sort();
}

export const priceText = (price: ModelPriceOverride | undefined, field: PriceField) =>
  price?.[field]?.toString() ?? "";

/** Allow decimal/exponent edits and all deletions, including temporarily invalid values; saving validates
 * the result. */
export function isPriceEdit(previous: string, next: string): boolean {
  if (/^\s*(?:\d*[.,]?\d*|(?:\d+[.,]?\d*|[.,]\d+)e[+-]?\d*)\s*$/i.test(next)) return true;
  if (next.length >= previous.length) return false;
  let start = 0;
  while (start < next.length && next[start] === previous[start]) start++;
  return next.slice(start) === previous.slice(previous.length - (next.length - start));
}

/** NaN for a text that is no price. */
function readPrice(text: string): number {
  const raw = text.trim().replace(",", ".");
  if (!/^(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(raw)) return NaN;
  const value = Number(raw);
  // A positive mantissa that underflows to 0 would silently save the model as free.
  return value === 0 && /[1-9]/.test(raw.split(/e/i)[0]!) ? NaN : value;
}

/** Blank cache prices use the input rate; explicit zero means free. */
function rowPrice(
  { values }: PriceDraft,
  saved: ModelPriceOverride | undefined,
  machine: string,
): ModelPriceOverride | string {
  const texts = PRICE_FIELDS.map((field) => ({
    ...field,
    text: values[field.key] ?? priceText(saved, field.key),
  }));
  const missing = texts.find(({ optional, text }) => !optional && blank(text));
  if (missing) return `${missing.label} is required on ${machine}.`;
  const typed = texts.filter(({ text }) => !blank(text));
  const { data } = ModelPriceOverride.safeParse(
    Object.fromEntries(typed.map(({ key, text }) => [key, readPrice(text)])),
  );
  return data ?? "Use non-negative numbers for prices.";
}

const MODEL_REQUIRED = "Enter a model ID.";

/**
 * What the machine holds once the drafts are saved, and by row why it cannot be. Drafts that
 * change nothing leave `settings` itself.
 */
export function applyDrafts(
  settings: PriceSettings,
  drafts: readonly PriceDraft[],
  machine: string,
): { readonly next: PriceSettings; readonly errors: Map<string, string> } {
  const errors = new Map<string, string>();
  let next = settings;
  for (const draft of drafts) {
    if (isEmptyDraft(draft)) continue;
    const { id, removed } = draft;
    const model = draft.model.trim();
    const savedPrice = entryOf(settings.priceOverrides, model);
    const savedAlias = entryOf(settings.modelAliases, model);
    const alias = removed ? undefined : (draft.alias ?? savedAlias)?.trim() || undefined;
    let price: ModelPriceOverride | undefined;
    if (alias !== undefined) {
      const problem =
        draft.alias === undefined && Object.keys(draft.values).length > 0
          ? `${machine} maps this model. Remove it from "Apply to" or clear its mapping first.`
          : model === ""
            ? MODEL_REQUIRED
            : alias === model
              ? "Map to a different model."
              : null;
      if (problem !== null) {
        errors.set(id, problem);
        continue;
      }
    } else if (
      !removed &&
      // Else a row cleared on a machine that prices the model automatically, which it goes on doing.
      (savedPrice || hasPrices(draft) || (draft.isNew && savedAlias === undefined))
    ) {
      const typed = model === "" ? MODEL_REQUIRED : rowPrice(draft, savedPrice, machine);
      if (typeof typed === "string") errors.set(id, typed);
      price = typeof typed === "string" ? savedPrice : typed;
    }
    if (alias !== savedAlias) {
      next = { ...next, modelAliases: withEntry(next.modelAliases, model, alias) };
    }
    if (PRICE_FIELDS.some(({ key }) => price?.[key] !== savedPrice?.[key])) {
      next = { ...next, priceOverrides: withEntry(next.priceOverrides, model, price) };
    }
  }
  // Checks the final batch, so clearing a mapping and reversing it in one save stays valid.
  for (const { id, model, removed } of drafts) {
    if (removed || errors.has(id)) continue;
    const seen = new Set<string>();
    let at: string | undefined = model.trim();
    for (; at !== undefined && !seen.has(at); at = entryOf(next.modelAliases, at)) seen.add(at);
    if (at !== undefined) errors.set(id, `Model mappings cannot form a cycle on ${machine}.`);
  }
  return { next, errors };
}

/**
 * Adds what is wrong with the new rows. One without a price or mapping still blocks Save, but its
 * error is empty until something is typed. A duplicate model is only flagged before a save attempt.
 */
export function rowErrors(
  planned: ReadonlyMap<string, string>,
  drafts: readonly PriceDraft[],
  models: readonly string[],
  attempted: boolean,
): ReadonlyMap<string, string> {
  const errors = new Map(planned);
  for (const draft of drafts) {
    if (!draft.isNew || isEmptyDraft(draft)) continue;
    const model = draft.model.trim();
    const listed =
      models.includes(model) ||
      drafts.some((other) => other.id !== draft.id && other.model.trim() === model);
    if (model === "") errors.set(draft.id, MODEL_REQUIRED);
    else if (!attempted && listed) {
      errors.set(draft.id, "This model already has a row. Edit its prices there.");
    } else if (isUnpriced(draft) && errors.has(draft.id)) errors.set(draft.id, "");
  }
  return errors;
}

const PREFILLED = "new:initial";

/** The table opened for `model` starts with a new row for it, unless the machine has one. */
export function initialDrafts(
  model: string | undefined,
  settings: PriceSettings | null,
): PriceDraft[] {
  if (model === undefined || customModels(settings).includes(model)) return [];
  return [{ id: PREFILLED, model, isNew: true, values: {} }];
}

/**
 * After the machine is picked or left out, a model-only row gives way to the model's saved row,
 * and the row for the model the table was opened for comes back where none is saved. It stays away
 * while that row is still there under another name.
 */
export function retargetDrafts(
  drafts: readonly PriceDraft[],
  model: string | undefined,
  settings: PriceSettings | null,
): PriceDraft[] {
  const listed = customModels(settings);
  const kept = drafts.filter(
    (draft) => !(isUnpriced(draft) && listed.includes(draft.model.trim())),
  );
  if (kept.some((draft) => draft.id === PREFILLED || draft.model.trim() === model)) return kept;
  return [...initialDrafts(model, settings), ...kept];
}

/**
 * The saved models, each with its draft, and the new rows. Once a save was tried, a model that a
 * new row holds is only shown there.
 */
export function tableRows(
  models: readonly string[],
  drafts: readonly PriceDraft[],
  attempted: boolean,
): PriceDraft[] {
  const added = drafts.filter(({ isNew }) => isNew);
  const saved = attempted
    ? models.filter((model) => !added.some((draft) => draft.model.trim() === model))
    : models;
  return [
    ...saved.map((model) => {
      const id = `model:${model}`;
      return drafts.find((draft) => draft.id === id) ?? { id, model, isNew: false, values: {} };
    }),
    ...added,
  ];
}

/** The drafts with this row in place. A saved row without edits is no draft. */
export function withRow(drafts: readonly PriceDraft[], row: PriceDraft): PriceDraft[] {
  const others = drafts.filter(({ id }) => id !== row.id);
  const edited = Object.keys(row.values).length > 0 || row.alias !== undefined;
  if (!row.isNew && !row.removed && !edited) return others;
  return others.length === drafts.length
    ? [...drafts, row]
    : drafts.map((draft) => (draft.id === row.id ? row : draft));
}

export function withPrice(
  row: PriceDraft,
  field: PriceField,
  text: string,
  saved: string,
): PriceDraft {
  const values = { ...row.values, [field]: text };
  if (!row.isNew && text === saved) delete values[field];
  return { ...row, values };
}

export function withAlias(row: PriceDraft, text: string, saved: string): PriceDraft {
  if (row.isNew || text !== saved) return { ...row, alias: text };
  const { alias: _restored, ...rest } = row;
  // A restored mapping hides the price inputs, so their typed values go too.
  return { ...rest, values: text === "" ? row.values : {} };
}
