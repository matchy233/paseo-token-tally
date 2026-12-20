// Ported from T3 Code (MIT, Copyright (c) 2026 T3 Tools Inc.)
// Source: apps/web/src/components/usage/usagePriceForm.ts. Parsing reports field errors instead
// of a bare null.
import type { ModelPriceOverride } from "../shared/priceSettings.js";

export const PRICE_FIELDS = [
  { key: "inputCostPerMillionTokens", label: "Input", optional: false },
  { key: "outputCostPerMillionTokens", label: "Output", optional: false },
  { key: "cacheReadCostPerMillionTokens", label: "Cache read", optional: true },
  { key: "cacheWriteCostPerMillionTokens", label: "Cache write", optional: true },
] as const;

type PriceKey = (typeof PRICE_FIELDS)[number]["key"];

export type PriceForm = { model: string } & Record<PriceKey, string>;

export type PriceFormError = "required" | "invalid";
export type PriceFormErrors = Partial<Record<keyof PriceForm, PriceFormError>>;

export type PriceFormResult =
  | { ok: true; model: string; price: ModelPriceOverride }
  | { ok: false; errors: PriceFormErrors };

const fieldText = (value: number | undefined) => value?.toString() ?? "";

export function priceForm(model = "", price?: ModelPriceOverride): PriceForm {
  const stored: Partial<ModelPriceOverride> = price ?? {};
  return {
    model,
    inputCostPerMillionTokens: fieldText(stored.inputCostPerMillionTokens),
    outputCostPerMillionTokens: fieldText(stored.outputCostPerMillionTokens),
    cacheReadCostPerMillionTokens: fieldText(stored.cacheReadCostPerMillionTokens),
    cacheWriteCostPerMillionTokens: fieldText(stored.cacheWriteCostPerMillionTokens),
  };
}

/** Allow decimal/exponent edits and all deletions, including temporarily invalid values; saving validates
 * the result. */
export function isPriceEdit(previous: string, next: string): boolean {
  if (/^\s*(?:\d*[.,]?\d*|(?:\d+[.,]?\d*|[.,]\d+)e[+-]?\d*)\s*$/i.test(next)) return true;
  if (next.length >= previous.length) return false;
  let start = 0;
  while (start < next.length && next[start] === previous[start]) start++;
  return next.slice(start) === previous.slice(previous.length - (next.length - start));
}

type Reading = { value: number | null } | { error: PriceFormError };

function readPrice(text: string): Reading {
  const raw = text.trim().replace(",", ".");
  if (raw === "") return { value: null };
  if (!/^(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(raw)) return { error: "invalid" };
  const value = Number(raw);
  // A positive mantissa that underflows to 0 would silently save the model as free.
  const underflow = value === 0 && /[1-9]/.test(raw.split(/e/i)[0] ?? "");
  return Number.isFinite(value) && value >= 0 && !underflow ? { value } : { error: "invalid" };
}

/** Blank cache prices use the input rate; explicit zero means free. */
export function parsePriceForm(form: PriceForm): PriceFormResult {
  const model = form.model.trim();
  const errors: PriceFormErrors = {};
  if (model.length === 0) errors.model = "required";
  const rates: Partial<Record<PriceKey, number>> = {};
  for (const field of PRICE_FIELDS) {
    const reading = readPrice(form[field.key]);
    if ("error" in reading) errors[field.key] = reading.error;
    else if (reading.value !== null) rates[field.key] = reading.value;
    else if (!field.optional) errors[field.key] = "required";
  }
  if (Object.keys(errors).length > 0) return { ok: false, errors };
  return {
    ok: true,
    model,
    price: {
      inputCostPerMillionTokens: rates.inputCostPerMillionTokens!,
      outputCostPerMillionTokens: rates.outputCostPerMillionTokens!,
      ...(rates.cacheReadCostPerMillionTokens === undefined
        ? {}
        : { cacheReadCostPerMillionTokens: rates.cacheReadCostPerMillionTokens }),
      ...(rates.cacheWriteCostPerMillionTokens === undefined
        ? {}
        : { cacheWriteCostPerMillionTokens: rates.cacheWriteCostPerMillionTokens }),
    },
  };
}
