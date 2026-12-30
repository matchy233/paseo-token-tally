// Reads JSON other programs wrote, so every field starts out unknown.
export type Fields = Record<string, unknown>;

export const nonEmptyString = (value: unknown): string | undefined =>
  typeof value === "string" && value.length > 0 ? value : undefined;

/** The number itself, or null when it is missing or not finite. */
export const finiteNumber = (value: unknown): number | null =>
  typeof value === "number" && Number.isFinite(value) ? value : null;

export function asObject(value: unknown): Fields | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Fields)
    : null;
}

/** The object `text` holds, or null when it is anything else. */
export function parseObject(text: string): Fields | null {
  try {
    return asObject(JSON.parse(text));
  } catch {
    return null;
  }
}

type Check = (value: unknown) => boolean;

export const isString = (value: unknown): value is string => typeof value === "string";
export const isBoolean = (value: unknown): value is boolean => typeof value === "boolean";
export const isCount = (value: unknown): value is number =>
  Number.isSafeInteger(value) && Number(value) >= 0;
export const absentOr =
  (isValid: Check): Check =>
  (value) =>
    value === undefined || isValid(value);
export const nullOr =
  (isValid: Check): Check =>
  (value) =>
    value === null || isValid(value);
export const listOf =
  (isValid: Check): Check =>
  (value) =>
    Array.isArray(value) && value.every((item) => isValid(item));

/** A guard for a saved object, with one check for each field of `T`. */
export const shapeOf =
  <T extends object>(checks: { readonly [K in keyof T]-?: Check }) =>
  (value: unknown): value is T => {
    const object = asObject(value);
    return (
      object !== null &&
      Object.entries<Check>(checks).every(([field, isValid]) => isValid(object[field]))
    );
  };
