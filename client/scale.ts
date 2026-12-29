// T3 Code's Tailwind scale as numbers (MIT, Copyright (c) 2026 T3 Tools Inc.): Tailwind v4 defaults
// plus apps/web/src/index.css (`--text-2xs`, `--text-3xs`, `--radius: 0.5rem`). Every size, gap,
// radius and type style on the Usage screen comes from here, named after the class it replaces.
import type { PluginTheme } from "@getpaseo/plugin";
import type { TextStyle } from "react-native";

/** `text-*`: font size with Tailwind's paired line height. */
export const TEXT = {
  "3xs": { fontSize: 10, lineHeight: 14 },
  "2xs": { fontSize: 11, lineHeight: 16 },
  xs: { fontSize: 12, lineHeight: 16 },
  compactFigure: { fontSize: 13, lineHeight: 18 },
  sm: { fontSize: 14, lineHeight: 20 },
  figure: { fontSize: 15, lineHeight: 20 },
  base: { fontSize: 16, lineHeight: 24 },
  lg: { fontSize: 18, lineHeight: 28 },
  xl: { fontSize: 20, lineHeight: 28 },
  "2xl": { fontSize: 24, lineHeight: 32 },
  "3xl": { fontSize: 30, lineHeight: 36 },
  "4xl": { fontSize: 36, lineHeight: 40 },
} as const satisfies Record<string, TextStyle>;

/** `font-*`. */
export const WEIGHT = {
  normal: "400",
  medium: "500",
  semibold: "600",
} as const satisfies Record<string, TextStyle["fontWeight"]>;

/** `font-mono`, T3's `--font-mono` stack: system fonts only. */
export const MONO =
  'ui-monospace, "SF Mono", "SFMono-Regular", Menlo, Consolas, "Liberation Mono", monospace';

/** `tabular-nums`. */
export const TABULAR: TextStyle["fontVariant"] = ["tabular-nums"];

export function space(steps: number): number {
  return steps * 4;
}

export const GAP = {
  inline: space(1),
  related: space(2),
  group: space(3),
  section: space(4),
  panel: space(6),
  spacious: space(8),
} as const;

export const DELAY_MS = { closePopover: 150, pending: 300, sidebarTooltip: 500 } as const;

/** `rounded-*`, from `--radius: 0.5rem`. */
export const RADIUS = { xs: 2, sm: 4, md: 6, lg: 8, xl: 12, "2xl": 16, full: 9999 } as const;

/** Icon `size-*`. */
export const ICON = { "3": 12, "3.5": 14, "4": 16, "4.5": 18 } as const;

/** T3's colour roles in Paseo's theme. */
export function roles(theme: PluginTheme) {
  const { colors } = theme;
  return {
    /** `text-foreground`. */
    foreground: colors.foreground,
    /** `text-muted-foreground`, also `text-icon-muted`. */
    muted: colors.foregroundMuted,
    /** `border-border`, also `bg-border` for separators. */
    border: colors.border,
    /** `bg-muted/50` row hover. */
    hover: colors.surface1,
    /** `bg-accent` on a highlighted menu item, one step above the popover. */
    highlight: colors.surface2,
    /** `bg-input/40`, the segmented track. */
    track: colors.surface2,
    /** `bg-popover` behind menus and popovers. */
    popover: colors.surface1,
    /** The page and dialog background. */
    background: colors.surface0,
    container: colors.surface1,
    accent: colors.accent,
    onAccent: colors.accentForeground,
    success: colors.statusSuccess,
    destructive: colors.statusDanger,
    warning: colors.statusWarning,
  };
}
