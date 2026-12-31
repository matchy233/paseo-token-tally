import type { PluginTheme } from "@getpaseo/plugin";
import { TextInput } from "@getpaseo/plugin/client/ui";
import type { ComponentProps } from "react";
import { Platform, type TextStyle } from "react-native";
import { RADIUS, roles, space, TYPE } from "./scale.js";
import { DISABLED_OPACITY } from "./style.js";

const WEB = Platform.OS === "web";

/** T3's `Input` in its two sizes, and its `MenuSearchInput`, which has no box of its own. */
const SIZES = {
  default: {
    height: space(8),
    paddingHorizontal: space(3) - 1,
    borderRadius: RADIUS.lg,
    borderWidth: 1,
    text: "body",
  },
  compact: {
    height: space(7.5),
    paddingHorizontal: space(2.5) - 1,
    borderRadius: RADIUS.md,
    borderWidth: 1,
    text: "label",
  },
  bare: {
    height: space(WEB ? 6.5 : 9),
    paddingHorizontal: 0,
    borderRadius: 0,
    borderWidth: 0,
    text: "body",
  },
} as const;

export function Field({
  theme,
  label,
  size,
  invalid = false,
  locked = false,
  style,
  ...input
}: Pick<
  ComponentProps<typeof TextInput>,
  "value" | "placeholder" | "autoFocus" | "inputMode" | "onChangeText" | "onSubmitEditing"
> & {
  readonly theme: PluginTheme;
  readonly label: string;
  readonly size: keyof typeof SIZES;
  readonly invalid?: boolean;
  readonly locked?: boolean;
  readonly style?: TextStyle;
}) {
  const role = roles(theme);
  const { text, ...box } = SIZES[size];
  const innerHeight = box.height - 2 * box.borderWidth;
  return (
    <TextInput
      {...input}
      accessibilityLabel={label}
      aria-invalid={invalid || undefined}
      placeholderTextColor={role.muted}
      underlineColorAndroid="transparent"
      autoCapitalize="none"
      autoCorrect={false}
      autoComplete="off"
      spellCheck={false}
      editable={!locked}
      style={{
        ...box,
        minWidth: 0,
        // Android pads inputs on its own, which would cut the text off.
        paddingVertical: 0,
        fontSize: TYPE[text].fontSize,
        // On native a `lineHeight` moves the text of an input with one line down.
        ...(WEB
          ? { lineHeight: innerHeight }
          : { textAlignVertical: "center", includeFontPadding: false }),
        borderColor: invalid ? role.destructive : role.border,
        backgroundColor: size === "bare" ? "transparent" : role.background,
        color: role.foreground,
        opacity: locked ? DISABLED_OPACITY : 1,
        ...style,
      }}
    />
  );
}
