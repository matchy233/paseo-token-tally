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

function digit(press: KeyPress): string {
  return press.code.startsWith("Digit") ? press.code.slice("Digit".length) : press.key;
}

function tabShortcut(press: KeyPress): UsageShortcut | null {
  const tab = TAB_KEYS[press.key.toLowerCase()];
  return tab ? { kind: "tab", tab } : null;
}

function rangeShortcut(press: KeyPress, mac: boolean): UsageShortcut | null {
  const { metaKey, ctrlKey } = press;
  const mod = mac ? metaKey && !ctrlKey : ctrlKey && !metaKey;
  if (!mod || !press.shiftKey || press.altKey) return null;
  const range = RANGE_DIGITS[digit(press)];
  return range ? { kind: "range", range } : null;
}

const plain = (press: KeyPress) =>
  !press.metaKey && !press.ctrlKey && !press.shiftKey && !press.altKey;

/** C, T and L pick a tab; Mod+Shift+1 to 4 pick a window, except on Limits. */
export function usageShortcut(
  press: KeyPress,
  where: { readonly mac: boolean; readonly focus: KeyFocus; readonly onLimits: boolean },
): UsageShortcut | null {
  if (where.focus !== "screen" || press.repeat || press.isComposing || press.defaultPrevented) {
    return null;
  }
  if (plain(press)) return tabShortcut(press);
  return where.onLimits ? null : rangeShortcut(press, where.mac);
}
