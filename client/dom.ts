import type { KeyboardEvent } from "react";
import { Platform } from "react-native";

declare module "react-native" {
  interface ViewProps {
    /** Web only: react-native-web listens for it on every view. */
    onKeyDown?: (event: KeyboardEvent<HTMLElement>) => void;
  }
}

/** The web page's document; null on iOS and Android. */
export function webDocument(): Document | null {
  return Platform.OS === "web" && typeof document !== "undefined" ? document : null;
}

/**
 * A host ref as a DOM element, on web only. React Native 0.86 on iOS and Android also defines a
 * global `HTMLElement` (its `ReactNativeElement`) that host refs pass `instanceof` for, but it has
 * no `addEventListener`, `contains` or `querySelectorAll`.
 */
export function webElement(value: unknown): HTMLElement | null {
  return webDocument() !== null && value instanceof HTMLElement ? value : null;
}
