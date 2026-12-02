// T3 Code's `surface-glass` (MIT, Copyright (c) 2026 T3 Tools Inc., apps/web/src/index.css):
// the background at 80% over a 12px blur saturated 1.14, or 16px and 1.08 in the dark theme.
import type { ViewStyle } from "react-native";

declare module "react-native" {
  interface ViewStyle {
    /** Web only: react-native-web passes it to CSS. Native ignores it. */
    backdropFilter?: string;
  }
}

const GLASS_OPACITY = 0.8;
const LIGHT_FILTER = "blur(12px) saturate(1.14)";
const DARK_FILTER = "blur(16px) saturate(1.08)";

const HEX = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i;
const RGB = /^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*(?:,\s*[\d.]+\s*)?\)$/i;

function channels(color: string): [number, number, number] | null {
  const hex = HEX.exec(color)?.[1];
  if (hex) {
    const full = hex.length === 3 ? [...hex].map((digit) => digit + digit).join("") : hex;
    return [0, 2, 4].map((at) => parseInt(full.slice(at, at + 2), 16)) as [number, number, number];
  }
  const rgb = RGB.exec(color);
  return rgb ? [Number(rgb[1]), Number(rgb[2]), Number(rgb[3])] : null;
}

/** `color` at `alpha`; a format it cannot read comes back unchanged, so it stays solid. */
export function withAlpha(color: string, alpha: number): string {
  const rgb = channels(color);
  return rgb ? `rgba(${rgb.join(", ")}, ${alpha})` : color;
}

/** A see-through blurred surface where the platform can blur what is behind it, else a solid one. */
export function glassStyle(surface: string, web: boolean): ViewStyle {
  const rgb = channels(surface);
  if (!web || !rgb) return { backgroundColor: surface };
  const [r, g, b] = rgb;
  const dark = 0.2126 * r + 0.7152 * g + 0.0722 * b < 127.5;
  return {
    backgroundColor: withAlpha(surface, GLASS_OPACITY),
    backdropFilter: dark ? DARK_FILTER : LIGHT_FILTER,
  };
}
