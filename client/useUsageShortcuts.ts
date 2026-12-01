import { type RefObject, useEffect, useRef } from "react";
import { Platform } from "react-native";
import { type KeyFocus, usageShortcut, type UsageShortcut } from "./shortcuts.js";

function typingIn(target: Element): boolean {
  return (
    ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName) ||
    target.closest('[contenteditable=""], [contenteditable="true"]') !== null
  );
}

/**
 * Focus inside the screen, or on something that holds it (the page body, a dialog the app opened
 * the screen in), counts as the screen's. A dialog the screen opens renders outside it.
 */
export function keyFocus(target: EventTarget | null, root: Element | null): KeyFocus {
  if (root === null || root.getClientRects().length === 0) return "elsewhere";
  if (!(target instanceof Element)) return "screen";
  if (root.contains(target)) return typingIn(target) ? "field" : "screen";
  return target.contains(root) ? "screen" : "elsewhere";
}

const isMac = () => /Mac|iPhone|iPad/.test(globalThis.navigator?.platform ?? "");

/** T3's Usage keys on web while the screen under `root` has focus; native builds have none. */
export function useUsageShortcuts(
  root: RefObject<unknown>,
  onLimits: boolean,
  apply: (shortcut: UsageShortcut) => void,
): void {
  const latest = useRef({ onLimits, apply });
  latest.current = { onLimits, apply };
  useEffect(() => {
    if (Platform.OS !== "web" || typeof window === "undefined") return;
    const mac = isMac();
    const onKeyDown = (event: KeyboardEvent) => {
      const node = root.current instanceof Element ? root.current : null;
      const shortcut = usageShortcut(event, {
        mac,
        focus: keyFocus(event.target, node),
        onLimits: latest.current.onLimits,
      });
      if (shortcut === null) return;
      event.preventDefault();
      event.stopPropagation();
      latest.current.apply(shortcut);
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [root]);
}
