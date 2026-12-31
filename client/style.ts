// Styles that most screens repeat, as short functions.
import { Platform, type TextStyle, type ViewStyle } from "react-native";
import { TABULAR, type TextRole, TYPE } from "./scale.js";

/** Children side by side, centred on the cross axis. */
export const row = (gap: number, more?: ViewStyle): ViewStyle => ({
  flexDirection: "row",
  alignItems: "center",
  gap,
  ...more,
});

/** A `row` that pushes its children to both ends. */
export const spread = (gap: number, more?: ViewStyle): ViewStyle =>
  row(gap, { justifyContent: "space-between", ...more });

/** T3's `grid-cols-*`: equal columns with `gap` between them. */
export function grid(columns: number, gap: number, rowGap: number) {
  const inset = columns === 1 ? 0 : gap / 2;
  return {
    frame: { flexDirection: "row", flexWrap: "wrap", marginHorizontal: -inset, rowGap },
    cell: { width: `${100 / columns}%`, paddingHorizontal: inset },
  } as const;
}

/** Fills the parent. */
export const COVER: ViewStyle = { position: "absolute", top: 0, right: 0, bottom: 0, left: 0 };

/** For a press target that only shows something: React Native Web gives each a pointer cursor. */
export const INSPECTABLE: ViewStyle | null = Platform.OS === "web" ? { cursor: "auto" } : null;

/** T3's `disabled:opacity-64`. */
export const DISABLED_OPACITY = 0.64;

/** What a calendar does not offer. It is fainter, because it can be most of a month. */
export const NOT_OFFERED_OPACITY = 0.4;

/** Text of a colour in one of the text styles. */
export const font = (color: string, role: TextRole, more?: TextStyle): TextStyle => ({
  color,
  ...TYPE[role],
  ...more,
});

/** `font` with digits of equal width. */
export const figures = (color: string, role: TextRole, more?: TextStyle): TextStyle =>
  font(color, role, { fontVariant: TABULAR, ...more });
