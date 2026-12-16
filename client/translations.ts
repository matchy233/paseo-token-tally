// Message keys and the English fallback used by helpers that run outside React.
import en from "./locales/en.json";

type PluralSuffix = "zero" | "one" | "two" | "few" | "many" | "other";

type NestedMessageKeys<Resource> = {
  [Key in keyof Resource & string]: Resource[Key] extends string
    ? Key extends `${infer Base}_${PluralSuffix}`
      ? Base
      : Key
    : `${Key}.${NestedMessageKeys<Resource[Key]>}`;
}[keyof Resource & string];

export type MessageKey = NestedMessageKeys<typeof en>;

/** A translator for this plugin's keys, with the interpolation values they require. */
export type Translate = (key: MessageKey, options?: Record<string, unknown>) => string;

function lookup(resource: unknown, key: string): string | undefined {
  let node: unknown = resource;
  for (const part of key.split(".")) {
    if (typeof node !== "object" || node === null) return undefined;
    node = (node as Record<string, unknown>)[part];
  }
  return typeof node === "string" ? node : undefined;
}

/**
 * English text for helpers called outside React (and their tests). Mirrors the SDK runtime's
 * plural and `{{name}}` interpolation rules for the English resource.
 */
export const english: Translate = (key, options = {}) => {
  const count = typeof options.count === "number" ? options.count : undefined;
  const suffix = count === undefined ? "" : count === 1 ? "_one" : "_other";
  const template =
    lookup(en, `${key}${suffix}`) ?? lookup(en, `${key}_other`) ?? lookup(en, key) ?? key;
  return template.replace(/\{\{-?\s*([^},\s]+)(?:[^}]*)\}\}/g, (_, name: string) => {
    const value = options[name];
    return value === undefined ? "" : String(value);
  });
};
