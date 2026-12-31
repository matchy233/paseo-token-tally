// Ported from T3 Code (MIT, Copyright (c) 2026 T3 Tools Inc.):
// apps/web/src/components/ui/dialog.tsx, dialog-styles.ts and the `dialog-glass` and
// `dialog-backdrop` utilities of apps/web/src/index.css.
import type { PluginTheme } from "@getpaseo/plugin";
import { Modal } from "@getpaseo/plugin/client/ui";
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
import { Pressable, ScrollView, Text, View } from "react-native";
import { isComposing, webDocument, webElement } from "./dom.js";
import { IconButton } from "./IconButton.js";
import { closePopup, dismissPopup } from "./menu.js";
import { RedactionProvider, useMaskEmails } from "./RedactedText.js";
import { GAP, roles, space } from "./scale.js";
import { COVER, font, row, spread } from "./style.js";
import { backdropSurface, floatingSurface } from "./surfaces.js";
import { UsageBackendContext } from "./usageBackend.js";

interface Layer {
  readonly id: string;
  readonly node: ReactNode;
}

type SetLayer = (update: (layer: Layer | null) => Layer | null) => void;

/** Draws a dialog over the page; null where Paseo's sheet shows it. */
const LayerContext = createContext<SetLayer | null>(null);
/** True while Paseo shows another page, which keeps its keys and its focus. */
const HiddenContext = createContext(false);
/** True inside the T3 overlay, false inside Paseo's sheet. */
const OverlayContext = createContext(false);

/**
 * Draws the open dialog over its children. Its own state holds the dialog, so pushing one never
 * re-renders `children` (the same element), which would push it again.
 */
export function OverlayHost({
  sheet,
  children,
}: {
  /** A phone, where T3 turns its dialog into a sheet, gets Paseo's sheet. */
  readonly sheet: boolean;
  readonly children: ReactNode;
}) {
  const [layer, setLayer] = useState<Layer | null>(null);
  const [hidden, setHidden] = useState(false);
  return (
    <LayerContext.Provider value={sheet ? null : setLayer}>
      <HiddenContext.Provider value={hidden}>
        <View
          style={{ flex: 1 }}
          onLayout={({ nativeEvent }) => {
            const away = nativeEvent.layout.width === 0;
            setHidden(away);
            if (away) closePopup();
          }}
        >
          {children}
          {layer ? (
            <View key={layer.id} style={COVER}>
              {layer.node}
            </View>
          ) : null}
        </View>
      </HiddenContext.Provider>
    </LayerContext.Provider>
  );
}

export interface DialogProps {
  readonly theme: PluginTheme;
  readonly title: string;
  readonly icon?: ReactNode;
  readonly description?: ReactNode;
  /** T3's `max-w-*` of the popup, `max-w-lg` by default. */
  readonly maxWidth?: number;
  readonly onClose: () => void;
  /** An optional `DialogPanel`, then an optional `DialogFooter`. */
  readonly children: ReactNode;
}

/** T3's `Dialog` + `DialogPopup` + `DialogHeader`, for every dialog of the screen. */
export function Dialog(props: DialogProps) {
  const setLayer = useContext(LayerContext);
  const hidden = useContext(HiddenContext);
  const backend = useContext(UsageBackendContext);
  const maskEmails = useMaskEmails();
  const id = useId();
  useEffect(() => {
    if (!setLayer) return;
    setLayer(() => ({ id, node: <DialogLayer {...props} /> }));
    return () => setLayer((layer) => (layer?.id === id ? null : layer));
  });
  // A sheet would cover the other page.
  if (setLayer || hidden) return null;
  return (
    <Modal
      title={props.title}
      icon={props.icon}
      open
      onOpenChange={(open) => {
        if (!open && !dismissPopup()) props.onClose();
      }}
    >
      <Modal.Content>
        {/* Paseo draws a sheet outside the screen's own providers. */}
        <UsageBackendContext.Provider value={backend}>
          <RedactionProvider value={maskEmails}>
            <Description {...props} />
            {props.children}
          </RedactionProvider>
        </UsageBackendContext.Provider>
      </Modal.Content>
    </Modal>
  );
}

function Description({ theme, description }: DialogProps) {
  return description ? <Text style={font(roles(theme).muted, "body")}>{description}</Text> : null;
}

function DialogLayer(props: DialogProps) {
  const { theme, title, icon, maxWidth = 512, onClose, children } = props;
  const role = roles(theme);
  const card = useWebFocus(onClose);
  return (
    <OverlayContext.Provider value>
      <Pressable
        accessibilityLabel="Close dialog"
        tabIndex={-1}
        onPress={() => onClose()}
        style={[COVER, backdropSurface(role)]}
      />
      <View
        pointerEvents="box-none"
        style={{ ...COVER, padding: space(4), alignItems: "center", justifyContent: "center" }}
      >
        <View
          ref={card}
          role="dialog"
          aria-modal
          aria-label={title}
          tabIndex={-1}
          style={[
            floatingSurface(role, "dialog"),
            { width: "100%", maxWidth, maxHeight: "100%", outlineWidth: 0 },
          ]}
        >
          <View style={{ gap: GAP.related, padding: space(6), paddingBottom: space(3) }}>
            <View style={row(GAP.related)}>
              {icon}
              <Text role="heading" style={font(role.foreground, "dialogTitle", { flexShrink: 1 })}>
                {title}
              </Text>
            </View>
            <Description {...props} />
          </View>
          {children}
          <IconButton
            variant="close"
            icon="X"
            label="Close"
            theme={theme}
            onPress={() => onClose()}
          />
        </View>
      </View>
    </OverlayContext.Provider>
  );
}

/**
 * T3's dialog focus on web: focus moves into the dialog unless a field there took it, Tab stays
 * inside it, Esc closes, and focus returns to where it was on close. None of it on a hidden page.
 */
function useWebFocus(onClose: () => void) {
  const card = useRef<View>(null);
  const hidden = useContext(HiddenContext);
  const latest = useRef({ onClose, hidden });
  latest.current = { onClose, hidden };
  // Layout effect: a key pressed right after the dialog appears must already find it focused and
  // listening, or Esc goes to the element that opened it and the dialog stays open.
  useLayoutEffect(() => {
    const page = webDocument();
    if (!page || hidden) return;
    const node = webElement(card.current);
    const previous = webElement(page.activeElement);
    if (node && !node.contains(page.activeElement)) node.focus();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || isComposing(event)) return;
      if (event.key === "Tab" && node) trapTab(node, event);
      if (event.key !== "Escape") return;
      event.preventDefault();
      latest.current.onClose();
    };
    // react-native-web keeps the keys of a text field from the document, but not from the dialog.
    const targets: (GlobalEventHandlers | null)[] = [node, page];
    for (const target of targets) target?.addEventListener("keydown", onKeyDown);
    return () => {
      for (const target of targets) target?.removeEventListener("keydown", onKeyDown);
      if (!latest.current.hidden && previous?.isConnected) previous.focus();
    };
  }, [hidden]);
  return card;
}

const TABBABLE =
  "a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), " +
  'textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/** Wraps Tab from the last control to the first and Shift+Tab from the first to the last. */
function trapTab(card: HTMLElement, event: KeyboardEvent) {
  const stops = Array.from(card.querySelectorAll<HTMLElement>(TABBABLE));
  const active = card.ownerDocument.activeElement;
  const inside = active !== card && card.contains(active);
  if (stops.length === 0 || (inside && active !== stops.at(event.shiftKey ? 0 : -1))) return;
  event.preventDefault();
  stops.at(event.shiftKey ? -1 : 0)?.focus();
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
        paddingBottom: space(beforeFooter ? 1 : 6),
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
      style={spread(GAP.related, {
        flexWrap: "wrap",
        ...(overlay && { paddingHorizontal: space(6), paddingVertical: space(4) }),
      })}
    >
      {children}
    </View>
  );
}
