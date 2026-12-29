import type { PluginTheme } from "@getpaseo/plugin";
import { Icon, Modal, ScrollView as SheetScrollView, TextInput } from "@getpaseo/plugin/client/ui";
import { memo, useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { menuSurface } from "./surfaces.js";
import { changeLabel, type ComparedChange, formatChange } from "./comparison.js";
import { webDocument, webElement } from "./dom.js";
import { withAlpha } from "./glass.js";
import { GAP, ICON, RADIUS, roles, space, TABULAR, TEXT, WEIGHT } from "./scale.js";
import { searchOptions } from "./screenFilter.js";
import {
  ActivityIndicator,
  type LayoutChangeEvent,
  Platform,
  Pressable,
  ScrollView,
  Text,
  View,
  type StyleProp,
  type TextStyle,
  type ViewStyle,
} from "react-native";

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
        const oldest = measuredWidths.keys().next().value;
        if (oldest !== undefined) measuredWidths.delete(oldest);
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
  const { foreground, muted: foregroundMuted } = roles(theme);
  return {
    sectionTitle: { color: foreground, ...TEXT.sm, fontWeight: WEIGHT.medium },
    label: { color: foregroundMuted, ...TEXT.xs },
    body: { color: foreground, ...TEXT.sm },
    muted: { color: foregroundMuted, ...TEXT.sm },
    figure: { color: foreground, ...TEXT.base, fontWeight: WEIGHT.medium, fontVariant: TABULAR },
    axis: { color: foregroundMuted, ...TEXT["3xs"], fontVariant: TABULAR },
  } satisfies Record<string, TextStyle>;
}

export function useDelayedFlag(active: boolean, delayMs: number): boolean {
  const [shown, setShown] = useState(false);
  useEffect(() => {
    if (!active) {
      setShown(false);
      return;
    }
    const timer = setTimeout(() => setShown(true), delayMs);
    return () => clearTimeout(timer);
  }, [active, delayMs]);
  return shown;
}

export function useTooltipTrigger(onOpenChange?: (open: boolean) => void) {
  const [hovered, setHovered] = useState(false);
  const [pinned, setPinned] = useState(false);
  function hover(next: boolean) {
    setHovered(next);
    onOpenChange?.(next || pinned);
  }
  return {
    open: hovered || pinned,
    trigger: {
      onHoverIn: () => hover(true),
      onHoverOut: () => hover(false),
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
  theme, label, height, testID, children,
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
    <View testID={testID} style={[page ? PAGE_STATE : CENTERED_STATE, { height, gap: GAP.related }]}>
      {children}
      <ActivityIndicator size="small" color={roles(theme).muted} />
      <Text accessibilityLiveRegion={page ? "polite" : undefined} style={page ? text.muted : text.label}>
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

/** Segmented toggle group: a muted track with the selected option raised. */
function SegmentedInner<Value extends string>({
  theme,
  label,
  options,
  value,
  onChange,
  onHoverOption,
}: {
  readonly theme: PluginTheme;
  readonly label: string;
  readonly options: readonly SegmentOption<Value>[];
  readonly value: Value;
  readonly onChange: (value: Value) => void;
  readonly onHoverOption?: (value: Value) => void;
}) {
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
            onHoverIn={onHoverOption ? () => onHoverOption(option.value) : undefined}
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
            <Text
              style={{
                ...TEXT.xs,
                color: selected ? role.foreground : role.muted,
                fontWeight: WEIGHT.medium,
              }}
            >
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
      <View
        style={{
          flexDirection: "row",
          flexWrap: "wrap",
          alignItems: "center",
          justifyContent: "space-between",
          gap: GAP.group,
        }}
      >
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
  accessibilityHint,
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
  const setHover = (next: boolean) => {
    setHovered(next);
    onHoverChange?.(next);
  };
  const content = typeof children === "function" ? children(active) : children;
  const shaded = [style, active ? { backgroundColor: roles(theme).hover } : null];
  if (onPress) {
    return (
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={accessibilityLabel}
        accessibilityHint={accessibilityHint ?? "Open details"}
        onPress={onPress}
        onHoverIn={() => setHover(true)}
        onHoverOut={() => setHover(false)}
        style={[...shaded, Platform.OS === "web" ? { cursor: "pointer" } : null]}
      >
        {content}
      </Pressable>
    );
  }
  return (
    <View
      role="row"
      aria-label={accessibilityLabel}
      onPointerEnter={() => setHover(true)}
      onPointerLeave={() => setHover(false)}
      style={shaded}
    >
      {content}
    </View>
  );
});

export interface FilterOption {
  readonly key: string;
  readonly label: string;
  readonly checked: boolean;
  readonly onPress: () => void;
  readonly leading?: ReactNode;
  /** Muted line under the label, such as a machine's state. */
  readonly detail?: string | null;
}

export interface MenuAction {
  readonly label: string;
  readonly icon: string;
  readonly onPress: () => void;
}

function MenuTrigger({
  theme,
  triggerRef,
  label,
  accessibilityLabel,
  open,
  outline,
  disabled,
  onPress,
}: {
  readonly theme: PluginTheme;
  readonly triggerRef: RefObject<View | null>;
  readonly label: string;
  readonly accessibilityLabel: string;
  readonly open: boolean;
  readonly outline: boolean;
  readonly disabled: boolean;
  readonly onPress: () => void;
}) {
  const [hovered, setHovered] = useState(false);
  const role = roles(theme);
  const lit = hovered || open;
  return (
    <Pressable
      ref={triggerRef}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      aria-expanded={open}
      disabled={disabled}
      onPress={onPress}
      onHoverIn={() => setHovered(true)}
      onHoverOut={() => setHovered(false)}
      style={[
        { flexDirection: "row", alignItems: "center", gap: GAP.inline, minWidth: 0 },
        outline ? outlineTrigger(role, lit, disabled) : null,
      ]}
    >
      <Text
        numberOfLines={1}
        style={{
          flexShrink: 1,
          minWidth: 0,
          color: role.foreground,
          ...TEXT.sm,
          fontWeight: WEIGHT.medium,
          textDecorationLine: !outline && lit ? "underline" : "none",
        }}
      >
        {label}
      </Text>
      <View style={{ opacity: lit ? 1 : 0.6, flexShrink: 0 }}>
        <Icon name="ChevronDown" size={ICON["3.5"]} color={role.muted} />
      </View>
    </Pressable>
  );
}

const openMenuClosers = new Set<() => void>();

function registerOpenMenu(close: () => void): () => void {
  for (const other of openMenuClosers) {
    if (other !== close) other();
  }
  openMenuClosers.add(close);
  return () => {
    openMenuClosers.delete(close);
  };
}

function useExclusiveMenu(open: boolean, close: () => void) {
  useEffect(() => {
    if (!open) return;
    return registerOpenMenu(close);
  }, [open, close]);
}

function menuItems(menu: HTMLElement): HTMLElement[] {
  return Array.from(menu.querySelectorAll<HTMLElement>('[role="menuitem"]'));
}

function focusMenuItem(menu: unknown, index: number | "first" | "last") {
  const element = webElement(menu);
  if (!element) return;
  const items = menuItems(element);
  if (items.length === 0) return;
  const target =
    index === "first"
      ? items[0]
      : index === "last"
        ? items[items.length - 1]
        : items[(index + items.length) % items.length];
  target?.focus();
}

const VIEWPORT_EDGE_MARGIN = space(2);
const DEFAULT_MAX_POPUP_HEIGHT = 400;
const FLIP_MIN_HEIGHT = 120;

interface ViewportClamp {
  readonly shift: number;
  readonly maxWidth: number;
  readonly maxHeight: number;
  readonly flipAbove: boolean;
}

interface ViewportBounds {
  readonly width: number;
  readonly top: number;
  readonly bottom: number;
}

function viewportBounds(win: Window | null | undefined): ViewportBounds {
  if (!win) return { width: 0, top: 0, bottom: 0 };
  const vv = win.visualViewport;
  if (vv && vv.width > 0 && vv.height > 0) {
    return { width: vv.width, top: vv.offsetTop, bottom: vv.offsetTop + vv.height };
  }
  return { width: win.innerWidth, top: 0, bottom: win.innerHeight };
}

function computeViewportClamp(
  rect: Pick<DOMRect, "left" | "right" | "top" | "width">,
  anchorRect: Pick<DOMRect, "top" | "bottom" | "height"> | null,
  currentShift: number,
  bounds: ViewportBounds,
): ViewportClamp {
  const maxWidth =
    bounds.width > 0
      ? Math.min(340, Math.max(160, Math.floor(bounds.width - VIEWPORT_EDGE_MARGIN * 2)))
      : 340;
  let nextShift = 0;
  if (bounds.width > 0 && rect.width > 0) {
    const naturalLeft = rect.left - currentShift;
    const naturalRight = rect.right - currentShift;
    if (naturalRight > bounds.width - VIEWPORT_EDGE_MARGIN) {
      nextShift = bounds.width - VIEWPORT_EDGE_MARGIN - naturalRight;
    }
    if (naturalLeft + nextShift < VIEWPORT_EDGE_MARGIN) {
      nextShift = VIEWPORT_EDGE_MARGIN - naturalLeft;
    }
  }
  let flipAbove = false;
  let availableHeight = DEFAULT_MAX_POPUP_HEIGHT;
  if (bounds.bottom > bounds.top) {
    if (anchorRect && anchorRect.height > 0) {
      const gap = space(1);
      const below = Math.max(0, Math.floor(bounds.bottom - anchorRect.bottom - gap - VIEWPORT_EDGE_MARGIN));
      const above = Math.max(0, Math.floor(anchorRect.top - bounds.top - gap - VIEWPORT_EDGE_MARGIN));
      if (below < FLIP_MIN_HEIGHT && above > below) {
        flipAbove = true;
        availableHeight = above;
      } else {
        availableHeight = below;
      }
    } else {
      availableHeight = Math.max(0, Math.floor(bounds.bottom - rect.top - VIEWPORT_EDGE_MARGIN));
    }
  }
  return {
    shift: Math.round(nextShift),
    maxWidth,
    maxHeight: Math.min(DEFAULT_MAX_POPUP_HEIGHT, availableHeight),
    flipAbove,
  };
}

function useViewportClamp(
  menuRef: RefObject<View | null>,
  align: "start" | "end",
): ViewportClamp {
  const [layout, setLayout] = useState<ViewportClamp>(() => {
    const bounds = viewportBounds(typeof window === "undefined" ? null : window);
    return {
      shift: 0,
      maxWidth:
        bounds.width > 0
          ? Math.min(340, Math.max(160, Math.floor(bounds.width - VIEWPORT_EDGE_MARGIN * 2)))
          : 340,
      maxHeight:
        bounds.bottom > bounds.top
          ? Math.min(DEFAULT_MAX_POPUP_HEIGHT, Math.max(0, Math.floor(bounds.bottom - bounds.top - VIEWPORT_EDGE_MARGIN * 2)))
          : DEFAULT_MAX_POPUP_HEIGHT,
      flipAbove: false,
    };
  });
  const shiftRef = useRef(0);
  shiftRef.current = layout.shift;

  useLayoutEffect(() => {
    if (Platform.OS !== "web") return;
    const measure = () => {
      const el = webElement(menuRef.current);
      const win = el?.ownerDocument.defaultView;
      const bounds = viewportBounds(win);
      if (!el || (bounds.width <= 0 && bounds.bottom <= bounds.top)) return;
      const anchorRect = el.parentElement?.getBoundingClientRect() ?? null;
      const next = computeViewportClamp(el.getBoundingClientRect(), anchorRect, shiftRef.current, bounds);
      setLayout((current) =>
        current.shift === next.shift &&
        current.maxWidth === next.maxWidth &&
        current.maxHeight === next.maxHeight &&
        current.flipAbove === next.flipAbove
          ? current
          : next,
      );
    };
    measure();
    const win = webElement(menuRef.current)?.ownerDocument.defaultView;
    const vv = win?.visualViewport;
    win?.addEventListener("resize", measure);
    vv?.addEventListener("resize", measure);
    vv?.addEventListener("scroll", measure);
    return () => {
      win?.removeEventListener("resize", measure);
      vv?.removeEventListener("resize", measure);
      vv?.removeEventListener("scroll", measure);
    };
  }, [menuRef, align]);

  return layout;
}

function useOutsidePress(open: boolean, containerRef: RefObject<View | null>, close: () => void) {
  useEffect(() => {
    const page = webDocument();
    if (!open || !page) return;
    const onPointerDown = (event: PointerEvent) => {
      const container = webElement(containerRef.current);
      if (container && event.target instanceof Node && container.contains(event.target)) return;
      close();
    };
    page.addEventListener("pointerdown", onPointerDown, true);
    return () => page.removeEventListener("pointerdown", onPointerDown, true);
  }, [open, containerRef, close]);
}

/** A popup under its trigger; Esc, a press outside it and another popup opening all close it. */
export function usePopup() {
  const [open, setOpen] = useState(false);
  const containerRef = useRef<View>(null);
  const triggerRef = useRef<View>(null);
  const close = useCallback(() => setOpen(false), []);
  const closeAndRestoreFocus = useCallback(() => {
    setOpen(false);
    webElement(triggerRef.current)?.focus();
  }, []);
  useExclusiveMenu(open, close);
  useEscape(open, closeAndRestoreFocus);
  useOutsidePress(open, containerRef, close);
  return { open, setOpen, close, containerRef, triggerRef };
}

/**
 * Clears Android EditText's default vertical padding and font padding so text is not clipped inside
 * compact single-line inputs; avoids setting `lineHeight` on native single-line inputs where it
 * shifts text downward.
 */
export function singleLineInputStyle(fontSize: number, webLineHeight: number): TextStyle {
  return Platform.OS === "web"
    ? { fontSize, lineHeight: webLineHeight, paddingVertical: 0 }
    : {
        fontSize,
        paddingVertical: 0,
        textAlignVertical: "center",
        includeFontPadding: false,
      };
}

function SelectOptionItem({
  theme,
  label,
  leading,
  selected,
  onSelect,
}: {
  readonly theme: PluginTheme;
  readonly label: string;
  readonly leading?: ReactNode;
  readonly selected: boolean;
  readonly onSelect: () => void;
}) {
  const [highlighted, setHighlighted] = useState(false);
  const role = roles(theme);
  return (
    <Pressable
      accessibilityRole="menuitem"
      aria-selected={selected}
      accessibilityLabel={label}
      onPress={onSelect}
      onHoverIn={() => setHighlighted(true)}
      onHoverOut={() => setHighlighted(false)}
      style={[
        {
          flexDirection: "row",
          alignItems: "center",
          gap: GAP.related,
          minHeight: Platform.OS === "web" ? space(7) : space(10),
          paddingVertical: space(1),
          paddingStart: space(2),
          paddingEnd: space(3),
          borderRadius: RADIUS.sm,
          backgroundColor: highlighted ? role.highlight : "transparent",
        },
        Platform.OS === "web" ? { cursor: "pointer" } : null,
      ]}
    >
      <View style={{ width: ICON["3.5"], flexShrink: 0 }}>
        {selected ? <Icon name="Check" size={ICON["3.5"]} color={role.foreground} /> : null}
      </View>
      {leading ? <View style={{ flexShrink: 0 }}>{leading}</View> : null}
      <Text numberOfLines={1} style={{ color: role.foreground, ...TEXT.xs, fontWeight: selected ? WEIGHT.medium : WEIGHT.normal, flexShrink: 1 }}>
        {label}
      </Text>
    </Pressable>
  );
}

/** T3's compact ghost `Select`: single-select dropdown used in narrow headers and selectors. */
export function SelectMenu<Value extends string>({
  theme,
  label,
  options,
  value,
  onChange,
  align = "end",
  outline = false,
  menuMinWidth = 132,
}: {
  readonly theme: PluginTheme;
  readonly label: string;
  readonly options: readonly SegmentOption<Value>[];
  readonly value: Value;
  readonly onChange: (value: Value) => void;
  readonly align?: "start" | "end";
  readonly outline?: boolean;
  readonly menuMinWidth?: number;
}) {
  const { open, setOpen, close, containerRef, triggerRef } = usePopup();
  const [hovered, setHovered] = useState(false);
  const menuRef = useRef<View>(null);
  const pendingFocusRef = useRef<"first" | "last" | null>(null);
  const role = roles(theme);

  useEffect(() => {
    const trigger = webElement(triggerRef.current);
    if (!trigger) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
      event.preventDefault();
      const target = event.key === "ArrowDown" ? "first" : "last";
      if (open) {
        focusMenuItem(menuRef.current, target);
      } else {
        pendingFocusRef.current = target;
        setOpen(true);
      }
    };
    trigger.addEventListener("keydown", onKeyDown);
    return () => trigger.removeEventListener("keydown", onKeyDown);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const menu = webElement(menuRef.current);
    const pending = pendingFocusRef.current;
    if (pending) {
      pendingFocusRef.current = null;
      focusMenuItem(menu, pending);
    }
    if (!menu) return;
    const onKeyDown = (event: KeyboardEvent) => {
      const items = menuItems(menu);
      const current = items.findIndex((item) => item === menu.ownerDocument.activeElement);
      if (event.key === "ArrowDown") {
        event.preventDefault();
        focusMenuItem(menu, current < 0 ? 0 : current + 1);
      } else if (event.key === "ArrowUp") {
        event.preventDefault();
        focusMenuItem(menu, current < 0 ? items.length - 1 : current - 1);
      } else if (event.key === "Home") {
        event.preventDefault();
        focusMenuItem(menu, "first");
      } else if (event.key === "End") {
        event.preventDefault();
        focusMenuItem(menu, "last");
      }
    };
    menu.addEventListener("keydown", onKeyDown);
    return () => menu.removeEventListener("keydown", onKeyDown);
  }, [open]);

  const currentOption = options.find((option) => option.value === value);
  const current = currentOption?.label ?? value;
  const lit = hovered || open;
  return (
    <View ref={containerRef} style={{ zIndex: open ? 60 : undefined, flexShrink: 1, minWidth: 0 }}>
      <Pressable
        ref={triggerRef}
        accessibilityRole="button"
        accessibilityLabel={label}
        aria-expanded={open}
        aria-haspopup="menu"
        onPress={() => setOpen((wasOpen) => !wasOpen)}
        onHoverIn={() => setHovered(true)}
        onHoverOut={() => setHovered(false)}
        style={[
          {
            height: space(7),
            flexDirection: "row",
            alignItems: "center",
            gap: GAP.inline,
            paddingHorizontal: outline ? space(2) : space(1),
            borderRadius: outline ? RADIUS.lg : RADIUS.md,
            borderWidth: outline ? 1 : 0,
            borderColor: outline ? role.border : "transparent",
            backgroundColor: outline
              ? lit
                ? role.highlight
                : role.popover
              : lit
                ? role.highlight
                : "transparent",
            minWidth: 0,
          },
          Platform.OS === "web" ? { cursor: "pointer" } : null,
        ]}
      >
        {currentOption?.leading ? <View style={{ flexShrink: 0 }}>{currentOption.leading}</View> : null}
        <Text
          numberOfLines={1}
          style={{ color: role.foreground, ...TEXT.xs, fontWeight: WEIGHT.medium, flexShrink: 1 }}
        >
          {current}
        </Text>
        <View style={{ opacity: lit ? 1 : 0.65, flexShrink: 0 }}>
          <Icon name="ChevronDown" size={ICON["3"]} color={role.muted} />
        </View>
      </Pressable>
      {open ? (
        <PopupSurface
          theme={theme}
          label={label}
          role="menu"
          align={align}
          minWidth={menuMinWidth}
          surfaceRef={menuRef}
          onClose={close}
        >
          {options.map((option) => (
            <SelectOptionItem
              key={option.value}
              theme={theme}
              label={option.label}
              leading={option.leading}
              selected={option.value === value}
              onSelect={() => {
                setOpen(false);
                onChange(option.value);
                webElement(triggerRef.current)?.focus();
              }}
            />
          ))}
        </PopupSurface>
      ) : null}
    </View>
  );
}

/** What opens under a one-row trigger: a panel kept inside the window on web, a sheet on native. */
export function PopupSurface({
  theme,
  label,
  role,
  align,
  minWidth,
  surfaceRef,
  onClose,
  children,
}: {
  readonly theme: PluginTheme;
  readonly label: string;
  readonly role: "menu" | "dialog";
  readonly align: "start" | "end";
  readonly minWidth: number;
  readonly surfaceRef: RefObject<View | null>;
  readonly onClose: () => void;
  readonly children: ReactNode;
}) {
  const clamped = useViewportClamp(surfaceRef, align);
  if (Platform.OS !== "web") {
    return (
      <Modal
        title={label}
        open
        onOpenChange={(next) => {
          if (!next) onClose();
        }}
      >
        <Modal.Content scrollable contentContainerStyle={{ padding: space(3), gap: GAP.inline }}>
          <View role={role} aria-label={label}>
            {children}
          </View>
        </Modal.Content>
      </Modal>
    );
  }
  return (
    <View
      ref={surfaceRef}
      role={role}
      aria-label={label}
      style={[
        menuSurface(roles(theme)),
        {
          ...(clamped.flipAbove
            ? { bottom: space(7) + space(1) }
            : { top: space(7) + space(1) }),
          minWidth,
          maxWidth: clamped.maxWidth,
          maxHeight: clamped.maxHeight,
          overflow: "hidden",
          ...(align === "end" ? { right: -clamped.shift } : { left: clamped.shift }),
        },
      ]}
    >
      <ScrollView style={{ flexShrink: 1, minHeight: 0 }}>{children}</ScrollView>
    </View>
  );
}

/**
 * T3's checkbox menu (`MenuPopup` with `MenuCheckboxItem`s): an "All" item, a separator, then an
 * item per option. Items toggle without closing the menu. `searchable` adds T3's
 * `MenuSearchInput`, named by its value, that narrows the items by label.
 */
export function FilterMenu({
  theme,
  label,
  accessibilityLabel,
  all,
  options,
  searchable,
  footer,
  outline = false,
  disabled = false,
}: {
  readonly theme: PluginTheme;
  readonly label: string;
  readonly accessibilityLabel: string;
  readonly all: Omit<FilterOption, "key" | "leading" | "detail">;
  readonly options: readonly FilterOption[];
  readonly searchable?: string;
  readonly footer?: MenuAction;
  /** Draws the trigger as T3's `Button variant="outline" size="sm"` instead of a text link. */
  readonly outline?: boolean;
  readonly disabled?: boolean;
}) {
  const { open, setOpen, close, containerRef, triggerRef } = usePopup();
  const [query, setQuery] = useState("");
  const shown = searchOptions(options, query);
  const hasDetail = options.some((option) => Boolean(option.detail));
  return (
    <View ref={containerRef} style={{ zIndex: open ? 60 : undefined, minWidth: 0, flexShrink: 1 }}>
      <MenuTrigger
        theme={theme}
        triggerRef={triggerRef}
        label={label}
        accessibilityLabel={accessibilityLabel}
        open={open}
        outline={outline}
        disabled={disabled}
        onPress={() => {
          setOpen((value) => !value);
          setQuery("");
        }}
      />
      {open ? (
        <FilterMenuSurface
          theme={theme}
          title={accessibilityLabel}
          all={all}
          shown={shown}
          searchable={searchable}
          query={query}
          onQueryChange={setQuery}
          footer={footer}
          outline={outline}
          hasDetail={hasDetail}
          onClose={close}
        />
      ) : null}
    </View>
  );
}

function FilterMenuSurface({
  theme,
  title,
  all,
  shown,
  searchable,
  query,
  onQueryChange,
  footer,
  outline,
  hasDetail,
  onClose,
}: {
  readonly theme: PluginTheme;
  readonly title: string;
  readonly all: Omit<FilterOption, "key" | "leading" | "detail">;
  readonly shown: readonly FilterOption[];
  readonly searchable?: string;
  readonly query: string;
  readonly onQueryChange: (value: string) => void;
  readonly footer?: MenuAction;
  readonly outline: boolean;
  readonly hasDetail: boolean;
  readonly onClose: () => void;
}) {
  const role = roles(theme);
  const menuRef = useRef<View>(null);
  const clamped = useViewportClamp(menuRef, "start");
  const header = (
    <>
      {searchable ? (
        <MenuSearch theme={theme} label={searchable} value={query} onChange={onQueryChange} />
      ) : null}
      <MenuCheckboxItem theme={theme} option={{ ...all, key: "all" }} />
      <MenuSeparator color={role.border} />
    </>
  );
  const listItems = (
    <>
      {shown.map((option) => (
        <MenuCheckboxItem key={option.key} theme={theme} option={option} />
      ))}
      {shown.length === 0 ? (
        <Text style={{ color: role.muted, ...TEXT.xs, padding: space(2) }}>No matches.</Text>
      ) : null}
    </>
  );
  const footerNode = footer ? (
    <>
      <MenuSeparator color={role.border} />
      <MenuActionItem
        theme={theme}
        action={footer}
        onSelect={() => {
          onClose();
          footer.onPress();
        }}
      />
    </>
  ) : null;

  if (Platform.OS !== "web") {
    return (
      <Modal
        title={title}
        open
        onOpenChange={(next) => {
          if (!next) onClose();
        }}
      >
        <Modal.Content
          scrollable={false}
          contentContainerStyle={{ padding: space(3), gap: GAP.inline, flex: 1, minHeight: 0 }}
        >
          {header}
          <SheetScrollView style={{ flex: 1, minHeight: 0 }} keyboardShouldPersistTaps="handled">
            {listItems}
          </SheetScrollView>
          {footerNode}
        </Modal.Content>
      </Modal>
    );
  }

  return (
    <View
      ref={menuRef}
      role="menu"
      aria-label={title}
      style={[
        menuSurface(role),
        {
          ...(clamped.flipAbove
            ? { bottom: (outline ? space(7) : TEXT.sm.lineHeight) + space(1) }
            : { top: (outline ? space(7) : TEXT.sm.lineHeight) + space(1) }),
          left: clamped.shift,
          minWidth: hasDetail ? 240 : 180,
          maxWidth: clamped.maxWidth,
          maxHeight: clamped.maxHeight,
          overflow: "hidden",
        },
      ]}
    >
      <ScrollView style={{ flexShrink: 1, minHeight: 0 }} keyboardShouldPersistTaps="handled">
        {header}
        {listItems}
        {footerNode}
      </ScrollView>
    </View>
  );
}

function MenuSeparator({ color }: { readonly color: string }) {
  return (
    <View
      role="separator"
      style={{
        marginHorizontal: space(2),
        marginVertical: space(1),
        height: 1,
        backgroundColor: color,
      }}
    />
  );
}

/** T3's `MenuItem`: icon + label, closing the menu when chosen. */
function MenuActionItem({
  theme,
  action,
  onSelect,
}: {
  readonly theme: PluginTheme;
  readonly action: MenuAction;
  readonly onSelect: () => void;
}) {
  const [highlighted, setHighlighted] = useState(false);
  const role = roles(theme);
  return (
    <Pressable
      accessibilityRole="menuitem"
      accessibilityLabel={action.label}
      onPress={onSelect}
      onHoverIn={() => setHighlighted(true)}
      onHoverOut={() => setHighlighted(false)}
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: GAP.related,
        minHeight: Platform.OS === "web" ? space(7) : space(10),
        paddingVertical: space(1),
        paddingHorizontal: space(2),
        borderRadius: RADIUS.sm,
        backgroundColor: highlighted ? role.highlight : "transparent",
      }}
    >
      <View style={{ opacity: 0.8 }}>
        <Icon name={action.icon} size={ICON["4"]} color={role.muted} />
      </View>
      <Text numberOfLines={1} style={{ flexShrink: 1, color: role.foreground, ...TEXT.sm }}>
        {action.label}
      </Text>
    </Pressable>
  );
}

/**
 * T3's menus close on Esc. The capture phase runs before a dialog's own Esc listener, which skips
 * an Esc already handled, so the first Esc closes only the menu.
 */
function useEscape(open: boolean, close: () => void) {
  const closeRef = useRef(close);
  closeRef.current = close;
  useEffect(() => {
    const page = webDocument();
    if (!open || !page) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      closeRef.current();
    };
    page.addEventListener("keydown", onKey, true);
    return () => page.removeEventListener("keydown", onKey, true);
  }, [open]);
}

function outlineTrigger(
  role: ReturnType<typeof roles>,
  hovered: boolean,
  disabled: boolean,
): ViewStyle {
  return {
    height: space(7),
    gap: GAP.inline,
    paddingHorizontal: space(2),
    borderRadius: RADIUS.lg,
    borderWidth: 1,
    borderColor: role.border,
    backgroundColor: hovered ? role.highlight : role.popover,
    opacity: disabled ? 0.64 : 1,
  };
}

/** T3's `MenuCheckboxItem`: a 1rem check column, the label, and an optional muted detail line under it. */
function MenuCheckboxItem({
  theme,
  option,
}: {
  readonly theme: PluginTheme;
  readonly option: FilterOption;
}) {
  const [highlighted, setHighlighted] = useState(false);
  const role = roles(theme);
  const hasDetail = Boolean(option.detail);
  return (
    <Pressable
      accessibilityRole="checkbox"
      aria-checked={option.checked}
      accessibilityLabel={option.label}
      onPress={option.onPress}
      onHoverIn={() => setHighlighted(true)}
      onHoverOut={() => setHighlighted(false)}
      style={[
        {
          flexDirection: "row",
          alignItems: hasDetail ? "flex-start" : "center",
          gap: GAP.related,
          minHeight: Platform.OS === "web" ? space(7) : space(10),
          paddingVertical: hasDetail ? space(2) : space(1),
          paddingStart: space(2),
          paddingEnd: space(3),
          borderRadius: RADIUS.sm,
          backgroundColor: highlighted ? role.highlight : "transparent",
        },
        Platform.OS === "web" ? { cursor: "pointer" } : null,
      ]}
    >
      <View style={{ width: ICON["4"], flexShrink: 0, paddingTop: hasDetail ? space(1) : 0 }}>
        {option.checked ? <Icon name="Check" size={ICON["4"]} color={role.foreground} /> : null}
      </View>
      <View style={{ flex: 1, minWidth: 0, gap: GAP.inline }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: GAP.related, minWidth: 0 }}>
          {option.leading}
          <Text numberOfLines={1} style={{ flexShrink: 1, minWidth: 0, color: role.foreground, ...TEXT.sm }}>
            {option.label}
          </Text>
        </View>
        {option.detail ? (
          <Text style={{ color: role.muted, ...TEXT.xs }}>{option.detail}</Text>
        ) : null}
      </View>
    </Pressable>
  );
}

/** T3's `MenuSearchInput`: an underlined field with a search icon. */
function MenuSearch({
  theme,
  label,
  value,
  onChange,
}: {
  readonly theme: PluginTheme;
  readonly label: string;
  readonly value: string;
  readonly onChange: (value: string) => void;
}) {
  const role = roles(theme);
  return (
    <View style={{ paddingHorizontal: space(2), paddingTop: space(1), paddingBottom: space(1) }}>
      <View
        style={{
          flexDirection: "row",
          alignItems: "center",
          gap: GAP.inline,
          paddingBottom: space(1),
          borderBottomWidth: 1,
          borderColor: role.border,
        }}
      >
        <View style={{ opacity: 0.55 }}>
          <Icon name="Search" size={ICON["4"]} color={role.muted} />
        </View>
        <TextInput
          accessibilityLabel={label}
          value={value}
          placeholder="Search"
          placeholderTextColor={role.muted}
          underlineColorAndroid="transparent"
          autoCapitalize="none"
          autoCorrect={false}
          onChangeText={onChange}
          style={{
            flex: 1,
            minWidth: 0,
            height: Platform.OS === "web" ? space(6.5) : space(9),
            paddingHorizontal: 0,
            color: role.foreground,
            ...singleLineInputStyle(TEXT.sm.fontSize, space(6.5)),
          }}
        />
      </View>
    </View>
  );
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
    <View
      role="img"
      aria-label={changeLabel(change)}
      style={{ flexDirection: "row", alignItems: "center", gap: GAP.inline }}
    >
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

/** Ported from T3 Code's `Button` (`apps/web/src/components/ui/button.tsx`), default size. */
export function Button({
  theme,
  label,
  onPress,
  disabled = false,
  variant = "default",
  accessibilityLabel,
}: {
  readonly theme: PluginTheme;
  readonly label: string;
  readonly onPress: () => void;
  readonly disabled?: boolean;
  readonly variant?: "default" | "ghost";
  readonly accessibilityLabel?: string;
}) {
  const [hovered, setHovered] = useState(false);
  const role = roles(theme);
  const primary = variant === "default";
  const active = hovered && !disabled;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? label}
      disabled={disabled}
      onPress={onPress}
      onHoverIn={() => setHovered(true)}
      onHoverOut={() => setHovered(false)}
      hitSlop={4}
      style={{
        height: space(8),
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "center",
        gap: GAP.related,
        paddingHorizontal: space(3),
        borderRadius: RADIUS.lg,
        borderWidth: 1,
        borderColor: primary ? role.accent : "transparent",
        backgroundColor: primary
          ? active
            ? withAlpha(role.accent, 0.9)
            : role.accent
          : active
            ? role.highlight
            : "transparent",
        opacity: disabled ? 0.64 : 1,
      }}
    >
      <Text
        style={{
          ...TEXT.sm,
          fontWeight: WEIGHT.medium,
          color: primary ? role.onAccent : role.foreground,
        }}
      >
        {label}
      </Text>
    </Pressable>
  );
}
