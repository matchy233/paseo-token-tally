import { Platform, type ViewStyle } from "react-native";
import { isDarkColor, withAlpha } from "./glass.js";
import { RADIUS, type roles, space } from "./scale.js";

type Colors = ReturnType<typeof roles>;

/** T3's `shadow-[…]` of dialogs, for the light and the dark theme, and Tailwind's own `lg` and `md`. */
const SHADOW = {
  popup: "0px 16px 20px rgba(0, 0, 0, 0.55)",
  details: "0px 4px 16px rgba(0, 0, 0, 0.12)",
  dialog: [
    "0px 24px 64px -24px rgba(0, 0, 0, 0.65)",
    "inset 0px 1px rgba(255, 255, 255, 0.04), 0px 24px 72px -20px rgba(0, 0, 0, 0.9)",
  ],
  lg: "0px 10px 15px -3px rgba(0, 0, 0, 0.1), 0px 4px 6px -4px rgba(0, 0, 0, 0.1)",
  md: "0px 4px 6px -1px rgba(0, 0, 0, 0.05), 0px 2px 4px -2px rgba(0, 0, 0, 0.05)",
} as const;

function shadow(role: Colors, kind: keyof typeof SHADOW): string {
  const value = SHADOW[kind];
  return typeof value === "string" ? value : value[isDarkColor(role.background) ? 1 : 0];
}

/** `outline` is the opacity of a border in the colour of the text; without one it is Paseo's. */
const FLOATING = {
  tooltip: { radius: RADIUS.md, padding: [space(1), space(2)], shadow: "md", outline: null },
  chart: { radius: RADIUS.xl, padding: [space(2), space(2.5)], shadow: "lg", outline: null },
  popover: { radius: RADIUS.xl, padding: [space(3), space(3)], shadow: "details", outline: 0.5 },
  dialog: { radius: RADIUS["2xl"], padding: [0, 0], shadow: "dialog", outline: 0.1 },
} as const;

/** What lies over the page. It is solid, because text below it would shine through T3's surfaces. */
export function floatingSurface(role: Colors, kind: keyof typeof FLOATING): ViewStyle {
  const { radius, padding, shadow: depth, outline } = FLOATING[kind];
  return {
    backgroundColor: role.background,
    borderRadius: radius,
    borderWidth: 1,
    borderColor: outline === null ? role.border : withAlpha(role.foreground, outline),
    paddingVertical: padding[0],
    paddingHorizontal: padding[1],
    boxShadow: shadow(role, depth),
  };
}

/** T3's `dialog-backdrop`: the page behind a dialog, washed out and out of focus. */
export function backdropSurface(role: Colors): ViewStyle {
  return {
    backgroundColor: withAlpha(role.background, isDarkColor(role.background) ? 0.64 : 0.6),
    ...(Platform.OS === "web" ? { backdropFilter: "blur(4px)" } : null),
  };
}

export function menuSurface(role: Colors): ViewStyle {
  return {
    position: "absolute",
    padding: space(1),
    borderRadius: RADIUS.lg,
    borderWidth: 1,
    borderColor: role.border,
    backgroundColor: role.popover,
    boxShadow: shadow(role, "popup"),
  };
}

export const CARD_PADDING = space(4);

export function cardSurface(role: Colors, level: "outer" | "inner"): ViewStyle {
  return {
    borderRadius: level === "outer" ? RADIUS.xl : RADIUS.lg,
    borderWidth: 1,
    borderColor: role.border,
    backgroundColor: level === "outer" ? role.container : role.background,
    padding: CARD_PADDING,
  };
}
