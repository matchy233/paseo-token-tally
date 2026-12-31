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

const type = <Size extends keyof typeof TEXT, Weight extends keyof typeof WEIGHT>(
  size: Size,
  weight: Weight,
) => ({ ...TEXT[size], fontWeight: WEIGHT[weight] });

/** The style of every text, named after what the text is for: see the table in docs/design.md. */
export const TYPE = {
  pageFigure: type("4xl", "semibold"),
  cardFigure: type("3xl", "semibold"),
  dialogFigure: type("2xl", "semibold"),
  /** `leading-snug`. */
  dialogTitle: { ...type("xl", "semibold"), lineHeight: 27.5 },
  ringFigure: type("lg", "semibold"),
  ringFigureLong: type("figure", "semibold"),
  ringFigureLongest: type("compactFigure", "semibold"),
  total: type("base", "medium"),
  bodyStrong: type("sm", "medium"),
  body: type("sm", "normal"),
  labelStrong: type("xs", "medium"),
  label: type("xs", "normal"),
  detail: { ...type("xs", "normal"), lineHeight: 18 },
  caption: type("2xs", "normal"),
  axis: type("3xs", "normal"),
};

export type TextRole = keyof typeof TYPE;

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

/** `rounded-*`, from `--radius: 0.5rem`. T3 has no `bar`. */
export const RADIUS = {
  xs: 2,
  bar: 3,
  sm: 4,
  md: 6,
  lg: 8,
  xl: 12,
  "2xl": 16,
  full: 9999,
} as const;

/** T3's sizes of buttons and of menus drawn as buttons. Their paddings leave room for the border. */
export const CONTROL = {
  default: {
    height: space(8),
    gap: space(2),
    paddingHorizontal: space(3) - 1,
    borderRadius: RADIUS.lg,
    text: "bodyStrong",
  },
  sm: {
    height: space(7),
    gap: space(1.5),
    paddingHorizontal: space(2.5) - 1,
    borderRadius: RADIUS.lg,
    text: "bodyStrong",
  },
  compact: {
    height: space(7),
    gap: space(1.5),
    paddingHorizontal: space(2) - 1,
    borderRadius: RADIUS.md,
    text: "labelStrong",
  },
  xs: {
    height: space(6),
    gap: space(1.5),
    paddingHorizontal: space(2) - 1,
    borderRadius: RADIUS.lg,
    text: "labelStrong",
  },
  /** Not T3's: the details of an account. */
  detail: {
    height: space(6.5),
    gap: space(1.5),
    paddingHorizontal: space(2),
    borderRadius: RADIUS.md,
    text: "labelStrong",
  },
} as const;

/** Icon `size-*`. */
export const ICON = { "3": 12, "3.5": 14, "4": 16, "4.5": 18, "5": 20 } as const;

/** Square buttons of one icon: T3's `icon`, `icon-sm`, `icon-xs` and `icon-micro`, and the calendar's. */
export const ICON_BUTTON = {
  close: { size: space(8), icon: ICON["4"], borderRadius: RADIUS.lg },
  header: { size: space(7), icon: ICON["3.5"], borderRadius: RADIUS.lg },
  row: { size: space(6), icon: ICON["3.5"], borderRadius: RADIUS.lg },
  inline: { size: space(5), icon: ICON["3.5"], borderRadius: RADIUS.sm },
  month: { size: space(7), icon: ICON["4"], borderRadius: RADIUS.md },
} as const;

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
