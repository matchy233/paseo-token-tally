// Registers this plugin's UI translations. The English resource is authoritative for keys and
// interpolation placeholders; other locales may omit plural forms their language does not use.
import { defineTranslations, useTranslation } from "@getpaseo/plugin/client";
import en from "./locales/en.json";
import zhCN from "./locales/zh-CN.json";
import type { Translate } from "./translations.js";

export const messages = defineTranslations({ resources: { en, "zh-CN": zhCN } });

/** The plugin's translator for the app's current language. Components re-render when it changes. */
export function useT(): { readonly locale: string; readonly t: Translate } {
  const { locale, t } = useTranslation(messages);
  // SAFETY: `Translate` only loosens placeholder values for helpers that take a translator as an
  // argument; every key still comes from the English resource.
  return { locale, t: t as Translate };
}
