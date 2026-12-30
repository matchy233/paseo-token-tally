import type { PluginTheme } from "@getpaseo/plugin";
import { Icon } from "@getpaseo/plugin/client/ui";
import {
  memo,
  type ReactNode,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import {
  ActivityIndicator,
  type LayoutChangeEvent,
  Platform,
  Pressable,
  type StyleProp,
  Text,
  type TextStyle,
  View,
  type ViewStyle,
} from "react-native";
import { changeLabel, type ComparedChange, formatChange } from "./comparison.js";
import { webElement } from "./dom.js";
import { withAlpha } from "./glass.js";
import { GAP, ICON, RADIUS, roles, space, TABULAR } from "./scale.js";
import { figures, font, row, spread } from "./style.js";

const MAX_MEASURED_WIDTHS = 256;
const measuredWidths = new Map<string, number>();

export function useMeasuredWidth(key: string) {
  const ref = useRef<View>(null);
  const [width, setWidth] = useState(() => measuredWidths.get(key) ?? 0);
  const measure = useCallback(
    (value: number) => {
      const next = Math.floor(value);
      if (next <= 0) return;
      if (!measuredWidths.has(key) && measuredWidths.size >= MAX_MEASURED_WIDTHS) {
        measuredWidths.delete(measuredWidths.keys().next().value!);
      }
      measuredWidths.set(key, next);
      setWidth(next);
    },
    [key],
  );
  // onLayout can arrive after the first paint, even when the pane has a cached width.
  useLayoutEffect(() => {
    const node = ref.current;
    if (!node) return;
    const element = webElement(node);
    if (element) measure(element.getBoundingClientRect().width);
    else node.measure((_x, _y, width) => measure(width));
  }, [measure]);
  const onLayout = useCallback(
    (event: LayoutChangeEvent) => measure(event.nativeEvent.layout.width),
    [measure],
  );
  return [width, onLayout, ref] as const;
}

export function textStyles(theme: PluginTheme) {
  const { foreground, muted } = roles(theme);
  return {
    sectionTitle: font(foreground, "sm", "medium"),
    label: font(muted, "xs"),
    body: font(foreground, "sm"),
    muted: font(muted, "sm"),
    figure: figures(foreground, "base", "medium"),
    axis: figures(muted, "3xs"),
  } satisfies Record<string, TextStyle>;
}

export function useDelayedFlag(active: boolean, delayMs: number): boolean {
  const [shown, setShown] = useState(false);
  useEffect(() => {
    if (!active) return;
    const timer = setTimeout(() => setShown(true), delayMs);
    return () => {
      clearTimeout(timer);
      setShown(false);
    };
  }, [active, delayMs]);
  return shown;
}

/** Whether the pointer is over a `Pressable`, and the handlers that keep track of it. */
export function useHover() {
  const [hovered, setHovered] = useState(false);
  return [
    hovered,
    { onHoverIn: () => setHovered(true), onHoverOut: () => setHovered(false) },
  ] as const;
}

/** A tooltip that opens while the pointer is over its trigger, and stays open after a press. */
export function useTooltipTrigger(onOpenChange?: (open: boolean) => void) {
  const [hovered, setHovered] = useState(false);
  const [pinned, setPinned] = useState(false);
  // React Native Web calls the onHoverOut it saw when the pointer came in, so neither may set
  // `pinned` from the value of its own render.
  const hover = (next: boolean) => () => {
    setHovered(next);
    onOpenChange?.(next || pinned);
  };
  return {
    open: hovered || pinned,
    trigger: {
      onHoverIn: hover(true),
      onHoverOut: hover(false),
      onPress: () => {
        setPinned((value) => !value);
        onOpenChange?.(hovered || !pinned);
      },
    },
  };
}

export const CENTERED_STATE = { alignItems: "center", justifyContent: "center" } as const;

export const PAGE_STATE = { ...CENTERED_STATE, minHeight: 320 } as const;

export function LoadingState({
  theme,
  label,
  height,
  testID,
  children,
}: {
  readonly theme: PluginTheme;
  readonly label: string;
  readonly height?: number;
  readonly testID?: string | undefined;
  readonly children?: ReactNode;
}) {
  const page = height === undefined;
  const text = textStyles(theme);
  return (
    <View
      testID={testID}
      style={[page ? PAGE_STATE : CENTERED_STATE, { height, gap: GAP.related }]}
    >
      {children}
      <ActivityIndicator size="small" color={roles(theme).muted} />
      <Text
        accessibilityLiveRegion={page ? "polite" : undefined}
        style={page ? text.muted : text.label}
      >
        {label}
      </Text>
    </View>
  );
}

export interface SegmentOption<Value extends string> {
  readonly value: Value;
  readonly label: string;
  readonly leading?: ReactNode;
  readonly minWidth?: number;
}

export interface ChoiceProps<Value extends string> {
  readonly theme: PluginTheme;
  readonly label: string;
  readonly options: readonly SegmentOption<Value>[];
  readonly value: Value;
  readonly onChange: (value: Value) => void;
}

/** Segmented toggle group: a muted track with the selected option raised. */
function SegmentedInner<Value extends string>({
  theme,
  label,
  options,
  value,
  onChange,
  onHoverOption,
}: ChoiceProps<Value> & { readonly onHoverOption?: (value: Value) => void }) {
  const role = roles(theme);
  return (
    <View
      accessibilityRole="tablist"
      accessibilityLabel={label}
      style={{
        flexDirection: "row",
        padding: space(1),
        borderRadius: RADIUS.lg,
        backgroundColor: role.track,
      }}
    >
      {options.map((option) => {
        const selected = option.value === value;
        return (
          <Pressable
            key={option.value}
            accessibilityRole="tab"
            aria-selected={selected}
            onPress={() => onChange(option.value)}
            onHoverIn={onHoverOption && (() => onHoverOption(option.value))}
            style={{
              minHeight: 24,
              minWidth: option.minWidth,
              alignItems: option.minWidth === undefined ? undefined : "center",
              justifyContent: "center",
              paddingHorizontal: space(2),
              paddingVertical: 0,
              borderRadius: RADIUS.md,
              borderWidth: 1,
              borderColor: selected ? role.border : "transparent",
              backgroundColor: selected ? role.background : "transparent",
            }}
          >
            <Text style={font(selected ? role.foreground : role.muted, "xs", "medium")}>
              {option.label}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}

export const Segmented = memo(SegmentedInner) as typeof SegmentedInner;

export function Section({
  theme,
  title,
  aside,
  gap = GAP.related,
  children,
}: {
  readonly theme: PluginTheme;
  readonly title: string;
  readonly aside?: ReactNode;
  readonly gap?: number;
  readonly children: ReactNode;
}) {
  return (
    <View style={{ gap }}>
      <View style={spread(GAP.group, { flexWrap: "wrap" })}>
        <Text accessibilityRole="header" style={textStyles(theme).sectionTitle}>
          {title}
        </Text>
        {aside}
      </View>
      {children}
    </View>
  );
}

/**
 * A table row that shades while the pointer is over it, as T3's `hover:bg-muted/50`, named
 * `accessibilityLabel`. With `onPress` the whole row is a button.
 */
export const HoverRow = memo(function HoverRow({
  theme,
  style,
  children,
  onPress,
  highlighted = false,
  onHoverChange,
  accessibilityLabel,
  accessibilityHint = "Open details",
}: {
  readonly theme: PluginTheme;
  readonly style: StyleProp<ViewStyle>;
  readonly children: ReactNode | ((hovered: boolean) => ReactNode);
  readonly onPress?: () => void;
  readonly highlighted?: boolean;
  readonly onHoverChange?: (hovered: boolean) => void;
  readonly accessibilityLabel?: string;
  readonly accessibilityHint?: string;
}) {
  const [hovered, setHovered] = useState(false);
  const active = hovered || highlighted;
  const hover = (next: boolean) => () => {
    setHovered(next);
    onHoverChange?.(next);
  };
  const content = typeof children === "function" ? children(active) : children;
  const shaded = [style, active && { backgroundColor: roles(theme).hover }];
  return onPress ? (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      accessibilityHint={accessibilityHint}
      onPress={onPress}
      onHoverIn={hover(true)}
      onHoverOut={hover(false)}
      style={shaded}
    >
      {content}
    </Pressable>
  ) : (
    <View
      role="row"
      aria-label={accessibilityLabel}
      onPointerEnter={hover(true)}
      onPointerLeave={hover(false)}
      style={shaded}
    >
      {content}
    </View>
  );
});

/**
 * Clears Android EditText's default vertical padding and font padding so text is not clipped inside
 * compact single-line inputs; avoids setting `lineHeight` on native single-line inputs where it
 * shifts text downward.
 */
export function singleLineInputStyle(fontSize: number, webLineHeight: number): TextStyle {
  return Platform.OS === "web"
    ? { fontSize, lineHeight: webLineHeight, paddingVertical: 0 }
    : { fontSize, paddingVertical: 0, textAlignVertical: "center", includeFontPadding: false };
}

/** How a figure moved since the earlier window, drawn as T3 draws limit pace: a muted trend icon. */
export function ChangeNote({
  theme,
  change,
  long = false,
}: {
  readonly theme: PluginTheme;
  readonly change: ComparedChange | null;
  /** Names the earlier window after the figure, for a figure that stands alone. */
  readonly long?: boolean;
}) {
  if (!change) return null;
  const direction = change.kind === "ratio" ? Math.sign(change.ratio) : 0;
  const text = formatChange(change);
  return (
    <View role="img" aria-label={changeLabel(change)} style={row(GAP.inline)}>
      {direction === 0 ? null : (
        <Icon
          name={direction > 0 ? "TrendingUp" : "TrendingDown"}
          size={ICON["3"]}
          color={roles(theme).muted}
        />
      )}
      <Text style={[textStyles(theme).label, { fontVariant: TABULAR }]}>
        {long ? `${text} vs ${change.span}` : text}
      </Text>
    </View>
  );
}

const BUTTON = {
  default: {
    box: { height: space(8), gap: GAP.related, paddingHorizontal: space(3) },
    text: "sm",
    faded: 0.64,
    hitSlop: 4,
  },
  compact: {
    box: { height: space(7), gap: GAP.inline, paddingHorizontal: space(2) },
    text: "xs",
    faded: 0.45,
    hitSlop: 0,
  },
} as const;

/** Ported from T3 Code's `Button` (`apps/web/src/components/ui/button.tsx`). */
export function Button({
  theme,
  label,
  onPress,
  disabled = false,
  variant = "default",
  size = "default",
  before,
  after,
  accessibilityLabel = label,
}: {
  readonly theme: PluginTheme;
  readonly label: string;
  readonly onPress: () => void;
  readonly disabled?: boolean;
  readonly variant?: "default" | "ghost" | "outline";
  readonly size?: keyof typeof BUTTON;
  readonly before?: ReactNode;
  readonly after?: ReactNode;
  readonly accessibilityLabel?: string;
}) {
  const [hovered, hover] = useHover();
  const role = roles(theme);
  const lit = hovered && !disabled;
  const { box, text, faded, hitSlop } = BUTTON[size];
  const [borderColor, resting, raised] = {
    default: [role.accent, role.accent, withAlpha(role.accent, 0.9)],
    ghost: ["transparent", "transparent", role.highlight],
    outline: [role.border, role.popover, role.highlight],
  }[variant];
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      disabled={disabled}
      onPress={onPress}
      {...hover}
      hitSlop={hitSlop}
      style={{
        ...box,
        ...CENTERED_STATE,
        flexDirection: "row",
        borderRadius: RADIUS.lg,
        borderWidth: 1,
        borderColor,
        backgroundColor: lit ? raised : resting,
        opacity: disabled ? faded : 1,
      }}
    >
      {before}
      <Text style={font(variant === "default" ? role.onAccent : role.foreground, text, "medium")}>
        {label}
      </Text>
      {after}
    </Pressable>
  );
}
