import { Platform, type ViewStyle } from "react-native";
import { glassStyle, withAlpha } from "./glass.js";
import { RADIUS, type roles, space } from "./scale.js";

type Colors = ReturnType<typeof roles>;

function shadow(opacity: number, radius: number, offset: number) {
  return {
    shadowColor: "#000",
    shadowOpacity: opacity,
    shadowRadius: radius,
    shadowOffset: { width: 0, height: offset },
  };
}

const tooltipShadow = shadow(0.12, 12, 6);
const floating = {
  hint: { radius: RADIUS.md, border: 1, depth: {} },
  summary: { radius: RADIUS.md, border: 0.7, depth: tooltipShadow },
  inlineChart: { radius: RADIUS.lg, border: 0.55, depth: tooltipShadow },
  chart: { radius: RADIUS.xl, border: 0.5, depth: shadow(0.1, 15, 10) },
  segment: { radius: RADIUS.xl, border: 0.5, depth: shadow(0.12, 16, 4) },
  dialog: { radius: RADIUS["2xl"], border: 0.08, depth: { ...shadow(0.9, 36, 24), elevation: 12 } },
};

export function floatingSurface(role: Colors, kind: keyof typeof floating): ViewStyle {
  const { radius, border, depth } = floating[kind];
  const edge = kind === "dialog" ? role.foreground : role.border;
  return {
    ...glassStyle(role.background, Platform.OS === "web"),
    borderRadius: radius,
    borderWidth: 1,
    borderColor: border === 1 ? edge : withAlpha(edge, border),
    ...depth,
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
    ...shadow(0.55, 20, 16),
    elevation: 6,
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
