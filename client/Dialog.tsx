// Ported from T3 Code (MIT, Copyright (c) 2026 T3 Tools Inc.):
// apps/web/src/components/ui/dialog.tsx, dialog-styles.ts and the `dialog-glass` and
// `dialog-backdrop` utilities of apps/web/src/index.css.
import type { PluginTheme } from "@getpaseo/plugin";
import { Icon, Modal } from "@getpaseo/plugin/client/ui";
import {
  createContext,
  type ReactNode,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { Platform, Pressable, ScrollView, Text, View } from "react-native";
import { glassStyle, withAlpha } from "./glass.js";
import { webDocument, webElement } from "./dom.js";
import { GAP, ICON, RADIUS, roles, space, TEXT, WEIGHT } from "./scale.js";

interface Layer {
  readonly id: string;
  readonly node: ReactNode;
}

type SetLayer = (update: (layer: Layer | null) => Layer | null) => void;

const LayerContext = createContext<SetLayer | null>(null);
const WidthContext = createContext(0);
/** True inside the T3 overlay, false inside the Paseo Modal fallback. */
const OverlayContext = createContext(false);

/**
 * Draws the open dialog over its children. Its own state holds the dialog, so pushing one never
 * re-renders `children` (the same element), which would push it again.
 */
export function OverlayHost({ children }: { readonly children: ReactNode }) {
  const [layer, setLayer] = useState<Layer | null>(null);
  const [width, setWidth] = useState(0);
  return (
    <LayerContext.Provider value={setLayer}>
      <WidthContext.Provider value={width}>
        <View style={{ flex: 1 }} onLayout={(event) => setWidth(event.nativeEvent.layout.width)}>
          {children}
          {layer ? <View key={layer.id} style={FILL}>{layer.node}</View> : null}
        </View>
      </WidthContext.Provider>
    </LayerContext.Provider>
  );
}

const FILL = { position: "absolute", top: 0, right: 0, bottom: 0, left: 0 } as const;

function usePushLayer(node: ReactNode | null) {
  const setLayer = useContext(LayerContext);
  const id = useId();
  useEffect(() => {
    if (!setLayer) return;
    if (node) {
      setLayer(() => ({ id, node }));
    } else {
      setLayer((layer) => (layer?.id === id ? null : layer));
    }
  }, [setLayer, id, node]);
  useEffect(() => {
    if (!setLayer) return;
    return () => setLayer((layer) => (layer?.id === id ? null : layer));
  }, [setLayer, id]);
}

export interface DialogProps {
  readonly theme: PluginTheme;
  readonly title: string;
  readonly icon?: ReactNode;
  readonly description: ReactNode;
  /** T3's `max-w-*` of the popup. */
  readonly maxWidth: number;
  /** Narrower screens get Paseo's Modal, as T3 turns its dialog into a sheet. */
  readonly overlayFrom: number;
  readonly onClose: () => void;
  /** `DialogPanel`, then an optional `DialogFooter`. */
  readonly children: ReactNode;
}

/** T3's `Dialog` + `DialogPopup` + `DialogHeader`, drawn over the screen by `OverlayHost`. */
export function Dialog(props: DialogProps) {
  const width = useContext(WidthContext);
  const overlay = useContext(LayerContext) !== null && width >= props.overlayFrom;
  usePushLayer(overlay ? <DialogLayer {...props} /> : null);
  if (overlay) return null;
  return (
    <Modal
      title={props.title}
      icon={props.icon}
      open
      onOpenChange={(open) => {
        if (!open) props.onClose();
      }}
    >
      <Modal.Content>
        <Text style={{ color: roles(props.theme).muted, ...TEXT.sm }}>{props.description}</Text>
        {props.children}
      </Modal.Content>
    </Modal>
  );
}

const web = Platform.OS === "web";

function DialogLayer({
  theme,
  title,
  icon,
  description,
  maxWidth,
  onClose,
  children,
}: DialogProps) {
  const role = roles(theme);
  const close = useRef(onClose);
  close.current = onClose;
  const card = useWebFocus(close);
  return (
    <OverlayContext.Provider value>
      <Pressable
        accessibilityLabel="Close dialog"
        tabIndex={-1}
        onPress={() => close.current()}
        style={[
          FILL,
          { backgroundColor: withAlpha(role.background, 0.64) },
          web ? { backdropFilter: "blur(4px)" } : null,
        ]}
      />
      <View
        pointerEvents="box-none"
        style={[FILL, { padding: space(4), alignItems: "center", justifyContent: "center" }]}
      >
        <View
          ref={card}
          role="dialog"
          aria-modal
          aria-label={title}
          tabIndex={-1}
          style={[
            glassStyle(role.background, web),
            {
              width: "100%",
              maxWidth,
              maxHeight: "100%",
              borderRadius: RADIUS["2xl"],
              borderWidth: 1,
              borderColor: withAlpha(role.foreground, 0.08),
              shadowColor: "#000",
              shadowOpacity: 0.9,
              shadowRadius: 36,
              shadowOffset: { width: 0, height: 24 },
              elevation: 12,
            },
            { outlineWidth: 0 },
          ]}
        >
          <View style={{ gap: GAP.related, padding: space(6), paddingBottom: space(3) }}>
            <View style={{ flexDirection: "row", alignItems: "center", gap: GAP.related }}>
              {icon}
              <Text
                role="heading"
                style={{
                  flexShrink: 1,
                  color: role.foreground,
                  ...TEXT.xl,
                  lineHeight: 27.5,
                  fontWeight: WEIGHT.semibold,
                }}
              >
                {title}
              </Text>
            </View>
            <Text style={{ color: role.muted, ...TEXT.sm }}>{description}</Text>
          </View>
          {children}
          <CloseButton theme={theme} onPress={() => close.current()} />
        </View>
      </View>
    </OverlayContext.Provider>
  );
}

/**
 * T3's dialog focus on web: focus moves into the dialog unless a field there took it, Tab stays
 * inside it, Esc closes, and focus returns to where it was on close.
 */
function useWebFocus(close: { readonly current: () => void }) {
  const card = useRef<View>(null);
  // Layout effect: a key pressed right after the dialog appears must already find it focused and
  // listening, or Esc goes to the element that opened it and the dialog stays open.
  useLayoutEffect(() => {
    const page = webDocument();
    if (!page) return;
    const node = webElement(card.current);
    const previous = webElement(page.activeElement);
    if (node && !node.contains(page.activeElement)) node.focus();
    const onKey = (event: KeyboardEvent) => handleDialogKey(node, event, close);
    page.addEventListener("keydown", onKey);
    return () => {
      page.removeEventListener("keydown", onKey);
      if (previous?.isConnected) previous.focus();
    };
  }, [close]);
  return card;
}

function handleDialogKey(
  node: HTMLElement | null,
  event: KeyboardEvent,
  close: { readonly current: () => void },
) {
  if (event.key === "Tab" && node) trapTab(node, event);
  if (event.key !== "Escape" || event.defaultPrevented) return;
  event.preventDefault();
  close.current();
}

const TABBABLE =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), ' +
  'textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/** Wraps Tab from the last control to the first and Shift+Tab from the first to the last. */
function trapTab(card: HTMLElement, event: KeyboardEvent) {
  const stops = Array.from(card.querySelectorAll<HTMLElement>(TABBABLE));
  const first = stops[0];
  if (!first) return;
  const last = stops[stops.length - 1] ?? first;
  const active = card.ownerDocument.activeElement;
  const inside = active !== card && card.contains(active);
  const edge = event.shiftKey ? first : last;
  if (inside && active !== edge) return;
  event.preventDefault();
  (event.shiftKey ? last : first).focus();
}

/** T3's close: `Button size="icon" variant="ghost"`, top right. */
function CloseButton({
  theme,
  onPress,
}: {
  readonly theme: PluginTheme;
  readonly onPress: () => void;
}) {
  const role = roles(theme);
  const [hovered, setHovered] = useState(false);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel="Close"
      onPress={onPress}
      onHoverIn={() => setHovered(true)}
      onHoverOut={() => setHovered(false)}
      style={{
        position: "absolute",
        top: space(2),
        right: space(2),
        width: space(8),
        height: space(8),
        alignItems: "center",
        justifyContent: "center",
        borderRadius: RADIUS.lg,
        backgroundColor: hovered ? role.highlight : "transparent",
      }}
    >
      <Icon name="X" size={ICON["4"]} color={role.muted} />
    </Pressable>
  );
}

/** T3's `DialogPanel`: the scrolling body. `beforeFooter` trims its bottom as T3 does. */
export function DialogPanel({
  beforeFooter = false,
  children,
}: {
  readonly beforeFooter?: boolean;
  readonly children: ReactNode;
}) {
  const overlay = useContext(OverlayContext);
  if (!overlay) return <View style={{ gap: GAP.section }}>{children}</View>;
  return (
    <ScrollView
      style={{ flexShrink: 1 }}
      contentContainerStyle={{
        gap: GAP.section,
        padding: space(6),
        paddingTop: space(1),
        paddingBottom: beforeFooter ? space(1) : space(6),
      }}
    >
      {children}
    </ScrollView>
  );
}

/** T3's `DialogFooter variant="bare"` with `sm:justify-between`. */
export function DialogFooter({ children }: { readonly children: ReactNode }) {
  const overlay = useContext(OverlayContext);
  return (
    <View
      style={{
        flexDirection: "row",
        flexWrap: "wrap",
        alignItems: "center",
        justifyContent: "space-between",
        gap: GAP.related,
        ...(overlay ? { paddingHorizontal: space(6), paddingVertical: space(4) } : null),
      }}
    >
      {children}
    </View>
  );
}
