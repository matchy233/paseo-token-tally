// Ported from T3 Code (MIT, Copyright (c) 2026 T3 Tools Inc.)
// Source: apps/web/src/components/usage/usageShortcuts.ts and the usage.* default keybindings in
// packages/shared/src/keybindings.ts (daafcc4a97).
import type { PresetRange } from "./window.js";

export type UsageTab = "cost" | "tokens" | "limits";

export type UsageShortcut =
  | { readonly kind: "tab"; readonly tab: UsageTab }
  | { readonly kind: "range"; readonly range: PresetRange };

/** The fields of a DOM `KeyboardEvent` a shortcut depends on. */
export interface KeyPress {
  readonly key: string;
  readonly code: string;
  readonly metaKey: boolean;
  readonly ctrlKey: boolean;
  readonly shiftKey: boolean;
  readonly altKey: boolean;
  readonly repeat: boolean;
  readonly isComposing: boolean;
  readonly defaultPrevented: boolean;
}

/** `field`: typing in a text field. `elsewhere`: focus outside the screen, as in a dialog over it. */
export type KeyFocus = "screen" | "field" | "elsewhere";

const TAB_KEYS: Readonly<Record<string, UsageTab>> = { c: "cost", t: "tokens", l: "limits" };
const RANGE_DIGITS: Readonly<Record<string, PresetRange>> = {
  "1": "24h",
  "2": "7d",
  "3": "30d",
  "4": "90d",
};

/** C, T and L pick a tab; Mod+Shift+1 to 4 pick a window, except on Limits. */
export function usageShortcut(
  press: KeyPress,
  where: { readonly mac: boolean; readonly focus: KeyFocus; readonly onLimits: boolean },
): UsageShortcut | null {
  const { key, code, metaKey, ctrlKey, shiftKey } = press;
  const ignored = press.repeat || press.isComposing || press.defaultPrevented || press.altKey;
  if (where.focus !== "screen" || ignored) return null;
  if (!metaKey && !ctrlKey && !shiftKey) {
    const tab = TAB_KEYS[key.toLowerCase()];
    return tab ? { kind: "tab", tab } : null;
  }
  const mod = where.mac ? metaKey && !ctrlKey : ctrlKey && !metaKey;
  if (where.onLimits || !mod || !shiftKey) return null;
  const range = RANGE_DIGITS[code.startsWith("Digit") ? code.slice("Digit".length) : key];
  return range ? { kind: "range", range } : null;
}
