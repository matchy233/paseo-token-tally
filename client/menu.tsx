// T3's `Menu` and `Select` with their popups.
import type { PluginTheme } from "@getpaseo/plugin";
import { Icon, Modal, ScrollView as SheetScrollView, TextInput } from "@getpaseo/plugin/client/ui";
import {
  type ReactNode,
  type RefObject,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import {
  Platform,
  Pressable,
  type PressableProps,
  ScrollView,
  Text,
  View,
  type ViewStyle,
} from "react-native";
import { webDocument, webElement } from "./dom.js";
import { GAP, ICON, RADIUS, roles, space, TEXT } from "./scale.js";
import { searchOptions } from "./screenFilter.js";
import { font, row } from "./style.js";
import { menuSurface } from "./surfaces.js";
import { type ChoiceProps, singleLineInputStyle, useHover } from "./ui.js";

const web = Platform.OS === "web";
const EDGE = space(2);
const MAX_HEIGHT = 400;
const LEAST_ROOM_BELOW = 120;

function viewport() {
  const { visualViewport: view, innerWidth, innerHeight } = window;
  const top = view?.offsetTop ?? 0;
  return { width: view?.width || innerWidth, top, bottom: top + (view?.height || innerHeight) };
}

const widest = (width: number) =>
  width > 0 ? Math.min(340, Math.max(160, Math.floor(width - EDGE * 2))) : 340;

/** Keeps a popup inside the window: moved sideways, and above its anchor where that has more room. */
function usePopupPlace(ref: RefObject<View | null>) {
  const [place, setPlace] = useState(() => {
    const { width, top, bottom } = viewport();
    const height = Math.max(0, Math.floor(bottom - top - EDGE * 2));
    return {
      shift: 0,
      maxWidth: widest(width),
      maxHeight: Math.min(MAX_HEIGHT, height),
      above: false,
    };
  });
  const shift = useRef(0);
  shift.current = place.shift;
  useLayoutEffect(() => {
    const popup = webElement(ref.current);
    const anchor = popup?.parentElement;
    if (!popup || !anchor) return;
    const measure = () => {
      const { width, top, bottom } = viewport();
      const box = popup.getBoundingClientRect();
      const at = anchor.getBoundingClientRect();
      const overflow = Math.min(0, width - EDGE - (box.right - shift.current));
      const room = (height: number) => Math.max(0, Math.floor(height - EDGE));
      const over = room(at.top - space(1) - top);
      const under = room(bottom - (at.height > 0 ? at.bottom + space(1) : box.top));
      const above = under < LEAST_ROOM_BELOW && over > under;
      const next = {
        shift: Math.round(Math.max(overflow, EDGE - (box.left - shift.current))),
        maxWidth: widest(width),
        maxHeight: Math.min(MAX_HEIGHT, above ? over : under),
        above,
      };
      setPlace((current) =>
        current.shift === next.shift &&
        current.maxWidth === next.maxWidth &&
        current.maxHeight === next.maxHeight &&
        current.above === next.above
          ? current
          : next,
      );
    };
    measure();
    const view = window.visualViewport;
    window.addEventListener("resize", measure);
    view?.addEventListener("resize", measure);
    view?.addEventListener("scroll", measure);
    return () => {
      window.removeEventListener("resize", measure);
      view?.removeEventListener("resize", measure);
      view?.removeEventListener("scroll", measure);
    };
  }, [ref]);
  return place;
}

/** Closes the popup that is open: there is one at a time. */
let closeOpenPopup: (() => void) | null = null;

/** A popup under its trigger; Esc, a press outside it and another popup opening all close it. */
export function usePopup() {
  const [open, setOpen] = useState(false);
  const containerRef = useRef<View>(null);
  const triggerRef = useRef<View>(null);
  const close = useCallback(() => setOpen(false), []);
  useEffect(() => {
    if (!open) return;
    closeOpenPopup?.();
    closeOpenPopup = close;
    const page = webDocument();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      close();
      webElement(triggerRef.current)?.focus();
    };
    const onPointerDown = ({ target }: PointerEvent) => {
      if (!(target instanceof Node && webElement(containerRef.current)?.contains(target))) close();
    };
    // The capture phase runs before a dialog's own Esc listener, which skips an Esc already
    // handled, so the first Esc closes only the popup.
    page?.addEventListener("keydown", onKeyDown, true);
    page?.addEventListener("pointerdown", onPointerDown, true);
    return () => {
      if (closeOpenPopup === close) closeOpenPopup = null;
      page?.removeEventListener("keydown", onKeyDown, true);
      page?.removeEventListener("pointerdown", onPointerDown, true);
    };
  }, [open, close]);
  return { open, setOpen, close, containerRef, triggerRef };
}

export const popupAnchor = (open: boolean): ViewStyle => ({
  zIndex: open ? 60 : undefined,
  flexShrink: 1,
  minWidth: 0,
});

interface PopupSurfaceProps {
  readonly theme: PluginTheme;
  readonly label: string;
  readonly role: "menu" | "dialog";
  readonly align?: "start" | "end";
  readonly minWidth: number;
  readonly triggerHeight?: number;
  readonly surfaceRef?: RefObject<View | null>;
  /** What a sheet keeps in place above and below its scrolling list. */
  readonly header?: ReactNode;
  readonly footer?: ReactNode;
  readonly onClose: () => void;
  readonly children: ReactNode;
}

function PopupPanel({
  theme,
  label,
  role,
  align = "start",
  minWidth,
  triggerHeight = space(7),
  surfaceRef,
  header,
  footer,
  children,
}: PopupSurfaceProps) {
  const ownRef = useRef<View>(null);
  const ref = surfaceRef ?? ownRef;
  const { shift, maxWidth, maxHeight, above } = usePopupPlace(ref);
  return (
    <View
      ref={ref}
      role={role}
      aria-label={label}
      style={{
        ...menuSurface(roles(theme)),
        [above ? "bottom" : "top"]: triggerHeight + space(1),
        ...(align === "end" ? { right: -shift } : { left: shift }),
        minWidth,
        maxWidth,
        maxHeight,
        overflow: "hidden",
      }}
    >
      <ScrollView style={{ flexShrink: 1, minHeight: 0 }} keyboardShouldPersistTaps="handled">
        {header}
        {children}
        {footer}
      </ScrollView>
    </View>
  );
}

/** What opens under a one-row trigger: a panel kept inside the window on web, a sheet on native. */
export function PopupSurface(props: PopupSurfaceProps) {
  if (web) return <PopupPanel {...props} />;
  const { label, role, header, footer, onClose, children } = props;
  const sheet = { padding: space(3), gap: GAP.inline };
  return (
    <Modal title={label} open onOpenChange={(open) => (open ? undefined : onClose())}>
      {header ? (
        <Modal.Content
          scrollable={false}
          contentContainerStyle={{ ...sheet, flex: 1, minHeight: 0 }}
        >
          {header}
          <SheetScrollView style={{ flex: 1, minHeight: 0 }} keyboardShouldPersistTaps="handled">
            {children}
          </SheetScrollView>
          {footer}
        </Modal.Content>
      ) : (
        <Modal.Content scrollable contentContainerStyle={sheet}>
          <View role={role} aria-label={label}>
            {children}
          </View>
        </Modal.Content>
      )}
    </Modal>
  );
}

function MenuTrigger({
  theme,
  triggerRef,
  label,
  name,
  open,
  outline,
  small = false,
  leading,
  disabled = false,
  onPress,
}: {
  readonly theme: PluginTheme;
  readonly triggerRef: RefObject<View | null>;
  readonly label: string;
  readonly name: string;
  readonly open: boolean;
  /** T3's `Button variant="outline"`, else a text link or, where `small`, a ghost button. */
  readonly outline: boolean;
  readonly small?: boolean;
  readonly leading?: ReactNode;
  readonly disabled?: boolean;
  readonly onPress: () => void;
}) {
  const [hovered, hover] = useHover();
  const role = roles(theme);
  const lit = hovered || open;
  return (
    <Pressable
      ref={triggerRef}
      accessibilityRole="button"
      accessibilityLabel={name}
      aria-expanded={open}
      aria-haspopup={small ? "menu" : undefined}
      disabled={disabled}
      onPress={onPress}
      {...hover}
      style={row(GAP.inline, {
        minWidth: 0,
        ...((outline || small) && {
          height: space(7),
          paddingHorizontal: space(outline ? 2 : 1),
          borderRadius: outline ? RADIUS.lg : RADIUS.md,
          borderWidth: outline ? 1 : 0,
          borderColor: role.border,
          backgroundColor: lit ? role.highlight : outline ? role.popover : "transparent",
          opacity: disabled ? 0.64 : 1,
        }),
      })}
    >
      {leading ? <View style={{ flexShrink: 0 }}>{leading}</View> : null}
      <Text
        numberOfLines={1}
        style={font(role.foreground, small ? "xs" : "sm", "medium", {
          flexShrink: 1,
          minWidth: 0,
          textDecorationLine: !outline && !small && lit ? "underline" : "none",
        })}
      >
        {label}
      </Text>
      <View style={{ opacity: lit ? 1 : small ? 0.65 : 0.6, flexShrink: 0 }}>
        <Icon name="ChevronDown" size={ICON[small ? "3" : "3.5"]} color={role.muted} />
      </View>
    </Pressable>
  );
}

function MenuRow({
  theme,
  style,
  ...press
}: Omit<PressableProps, "style"> & { readonly theme: PluginTheme; readonly style?: ViewStyle }) {
  const [hovered, hover] = useHover();
  return (
    <Pressable
      accessibilityRole="menuitem"
      {...press}
      {...hover}
      style={row(GAP.related, {
        minHeight: space(web ? 7 : 10),
        paddingVertical: space(1),
        paddingStart: space(2),
        paddingEnd: space(3),
        borderRadius: RADIUS.sm,
        backgroundColor: hovered ? roles(theme).highlight : "transparent",
        ...style,
      })}
    />
  );
}

const CheckColumn = ({
  theme,
  checked,
  size,
  paddingTop,
}: {
  readonly theme: PluginTheme;
  readonly checked: boolean;
  readonly size: number;
  readonly paddingTop?: number;
}) => (
  <View style={{ width: size, flexShrink: 0, paddingTop }}>
    {checked ? <Icon name="Check" size={size} color={roles(theme).foreground} /> : null}
  </View>
);

/** Where a key moves the focus among a menu's items; `at` is -1 while none of them has it. */
const MENU_KEYS: Readonly<Record<string, (at: number, count: number) => number>> = {
  ArrowDown: (at) => at + 1,
  ArrowUp: (at, count) => (at < 0 ? count : at) - 1,
  Home: () => 0,
  End: (_, count) => count - 1,
};

function focusItem(menu: HTMLElement, step: (typeof MENU_KEYS)[string]) {
  const items = Array.from(menu.querySelectorAll<HTMLElement>('[role="menuitem"]'));
  const at = items.findIndex((item) => item === menu.ownerDocument.activeElement);
  items.at(step(at, items.length) % items.length)?.focus();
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
}: ChoiceProps<Value> & {
  readonly align?: "start" | "end";
  readonly outline?: boolean;
  readonly menuMinWidth?: number;
}) {
  const { open, setOpen, close, containerRef, triggerRef } = usePopup();
  const menuRef = useRef<View>(null);
  const openedBy = useRef<string | null>(null);

  useEffect(() => {
    const container = webElement(containerRef.current);
    if (!container) return;
    const onKeyDown = (event: KeyboardEvent) => {
      const menu = webElement(menuRef.current);
      const step = MENU_KEYS[event.key];
      const onItem = event.target instanceof Node && menu?.contains(event.target);
      if (!step || !(onItem || event.key.startsWith("Arrow"))) return;
      event.preventDefault();
      if (menu) return focusItem(menu, step);
      openedBy.current = event.key;
      setOpen(true);
    };
    container.addEventListener("keydown", onKeyDown);
    return () => container.removeEventListener("keydown", onKeyDown);
  }, []);

  useEffect(() => {
    const menu = webElement(menuRef.current);
    const step = MENU_KEYS[openedBy.current ?? ""];
    openedBy.current = null;
    if (menu && step) focusItem(menu, step);
  }, [open]);

  const current = options.find((option) => option.value === value);
  return (
    <View ref={containerRef} style={popupAnchor(open)}>
      <MenuTrigger
        theme={theme}
        triggerRef={triggerRef}
        label={current?.label ?? value}
        name={label}
        open={open}
        outline={outline}
        small
        leading={current?.leading}
        onPress={() => setOpen(!open)}
      />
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
          {options.map((option) => {
            const selected = option.value === value;
            return (
              <MenuRow
                key={option.value}
                theme={theme}
                aria-selected={selected}
                accessibilityLabel={option.label}
                onPress={() => {
                  close();
                  onChange(option.value);
                  webElement(triggerRef.current)?.focus();
                }}
              >
                <CheckColumn theme={theme} checked={selected} size={ICON["3.5"]} />
                {option.leading ? <View style={{ flexShrink: 0 }}>{option.leading}</View> : null}
                <Text
                  numberOfLines={1}
                  style={font(roles(theme).foreground, "xs", selected ? "medium" : "normal", {
                    flexShrink: 1,
                  })}
                >
                  {option.label}
                </Text>
              </MenuRow>
            );
          })}
        </PopupSurface>
      ) : null}
    </View>
  );
}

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
  const role = roles(theme);
  const shown = searchOptions(options, query);
  const separator = (
    <View
      role="separator"
      style={{
        marginHorizontal: space(2),
        marginVertical: space(1),
        height: 1,
        backgroundColor: role.border,
      }}
    />
  );
  return (
    <View ref={containerRef} style={popupAnchor(open)}>
      <MenuTrigger
        theme={theme}
        triggerRef={triggerRef}
        label={label}
        name={accessibilityLabel}
        open={open}
        outline={outline}
        disabled={disabled}
        onPress={() => {
          setOpen(!open);
          setQuery("");
        }}
      />
      {open ? (
        <PopupSurface
          theme={theme}
          label={accessibilityLabel}
          role="menu"
          minWidth={options.some(({ detail }) => detail) ? 240 : 180}
          triggerHeight={outline ? space(7) : TEXT.sm.lineHeight}
          onClose={close}
          header={
            <>
              {searchable ? (
                <MenuSearch theme={theme} label={searchable} value={query} onChange={setQuery} />
              ) : null}
              <MenuCheckboxItem theme={theme} option={all} />
              {separator}
            </>
          }
          footer={
            footer ? (
              <>
                {separator}
                <MenuRow
                  theme={theme}
                  accessibilityLabel={footer.label}
                  onPress={() => {
                    close();
                    footer.onPress();
                  }}
                  style={{ paddingEnd: space(2) }}
                >
                  <View style={{ opacity: 0.8 }}>
                    <Icon name={footer.icon} size={ICON["4"]} color={role.muted} />
                  </View>
                  <Text numberOfLines={1} style={font(role.foreground, "sm", undefined, SHRINK)}>
                    {footer.label}
                  </Text>
                </MenuRow>
              </>
            ) : null
          }
        >
          {shown.map((option) => (
            <MenuCheckboxItem key={option.key} theme={theme} option={option} />
          ))}
          {shown.length === 0 ? (
            <Text style={font(role.muted, "xs", undefined, { padding: space(2) })}>
              No matches.
            </Text>
          ) : null}
        </PopupSurface>
      ) : null}
    </View>
  );
}

const SHRINK = { flexShrink: 1, minWidth: 0 } as const;

/** T3's `MenuCheckboxItem`: a 1rem check column, the label, and an optional muted detail line under it. */
function MenuCheckboxItem({
  theme,
  option: { label, checked, leading, detail, onPress },
}: {
  readonly theme: PluginTheme;
  readonly option: Omit<FilterOption, "key">;
}) {
  const role = roles(theme);
  return (
    <MenuRow
      theme={theme}
      accessibilityRole="checkbox"
      aria-checked={checked}
      accessibilityLabel={label}
      onPress={onPress}
      style={detail ? { alignItems: "flex-start", paddingVertical: space(2) } : {}}
    >
      <CheckColumn
        theme={theme}
        checked={checked}
        size={ICON["4"]}
        paddingTop={detail ? space(1) : 0}
      />
      <View style={{ flex: 1, minWidth: 0, gap: GAP.inline }}>
        <View style={row(GAP.related, { minWidth: 0 })}>
          {leading}
          <Text numberOfLines={1} style={font(role.foreground, "sm", undefined, SHRINK)}>
            {label}
          </Text>
        </View>
        {detail ? <Text style={font(role.muted, "xs")}>{detail}</Text> : null}
      </View>
    </MenuRow>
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
    <View style={{ paddingHorizontal: space(2), paddingVertical: space(1) }}>
      <View
        style={row(GAP.inline, {
          paddingBottom: space(1),
          borderBottomWidth: 1,
          borderColor: role.border,
        })}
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
            height: space(web ? 6.5 : 9),
            paddingHorizontal: 0,
            color: role.foreground,
            ...singleLineInputStyle(TEXT.sm.fontSize, space(6.5)),
          }}
        />
      </View>
    </View>
  );
}
