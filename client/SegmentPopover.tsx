// Ported from T3 Code (MIT, Copyright (c) 2026 T3 Tools Inc.): SegmentPopover, the shared segment
// popover and the reset-credit confirm of apps/web/src/components/usage/UsageLimitsPooled.tsx and
// UsageLimits.tsx. Paseo gives plugin screens no anchored popover, so this one is drawn in place.
import type { PluginTheme } from "@getpaseo/plugin";
import { Modal, useToast } from "@getpaseo/plugin/client/ui";
import { useMutation } from "@tanstack/react-query";
import {
  createContext,
  memo,
  use,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import { Platform, Pressable, Text, View, type StyleProp, type ViewStyle } from "react-native";
import { useUsageBackend } from "./usageBackend.js";
import { glassStyle, withAlpha } from "./glass.js";
import { RedactedText } from "./RedactedText.js";
import type { LimitDisplayMode, LimitPoolMember, LimitPoolReset } from "./limits.js";
import { knownProvider, ProviderMark } from "./providers.js";
import {
  outcomeText,
  resetCreditFailureText,
  popoverPlacement,
  type Rect,
  type ResetCreditChoice,
} from "./resetCredits.js";
import {
  redeemAttempt,
  segmentDetails,
  type RedeemAttempt,
  type SegmentDetailModel,
} from "./segmentDetails.js";
import { DELAY_MS, GAP, ICON, RADIUS, roles, space, TABULAR, TEXT, WEIGHT } from "./scale.js";

const POPOVER_WIDTH = 288;
/** Allow the pointer to cross the gap between a segment and its popover. */
const INLINE_POPOVER = Platform.OS === "web";

export interface SegmentPayload {
  readonly member: LimitPoolMember;
  readonly reset: LimitPoolReset | undefined;
}

/** Refreshes one account by its report id. */
export interface AccountRefresh {
  readonly pending: string | null;
  /** A manual refresh is running, so no other can start. */
  readonly busy: boolean;
  readonly run: (reportId: string) => void;
}

interface Anchored {
  readonly key: string;
  readonly payload: SegmentPayload;
  readonly anchor: Rect;
  readonly trigger: View | null;
  readonly pinned: boolean;
}

interface PopoverActions {
  hoverOpen(key: string, payload: SegmentPayload, trigger: View | null): void;
  pressToggle(key: string, payload: SegmentPayload, trigger: View | null): void;
  closeSoon(): void;
  keepOpen(): void;
}

const PopoverActionsContext = createContext<PopoverActions | null>(null);
const PopoverOpenKeyContext = createContext<string | null>(null);

const payloadKey = ({ member }: SegmentPayload) =>
  `${member.account.key}:${member.window.kind}:${member.window.id}`;

function domNodeOf(view: View | null): Element | null {
  if (!view || typeof Element === "undefined") return null;
  return view instanceof Element ? view : null;
}

/** The one popover every segment shares: hover opens on web, click pins/toggles, outside click or Escape closes. */
function usePopover(rootRef: RefObject<View | null>, floatingRef: RefObject<View | null>) {
  const [active, setActive] = useState<Anchored | null>(null);
  const activeRef = useRef<Anchored | null>(null);
  activeRef.current = active;
  const closeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const cancelClose = useCallback(() => {
    if (closeTimer.current) clearTimeout(closeTimer.current);
    closeTimer.current = null;
  }, []);
  useEffect(() => cancelClose, [cancelClose]);

  const close = useCallback(() => {
    cancelClose();
    setActive(null);
  }, [cancelClose]);

  useEffect(() => {
    if (!active || !INLINE_POPOVER || typeof document === "undefined") return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target;
      if (!(target instanceof Node)) return;
      const floating = domNodeOf(floatingRef.current);
      if (floating?.contains(target)) return;
      const trigger = domNodeOf(active.trigger);
      if (trigger?.contains(target)) return;
      close();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") close();
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [active, close, floatingRef]);

  const openMeasured = useCallback(
    (key: string, payload: SegmentPayload, trigger: View | null, pinned: boolean) => {
      cancelClose();
      if (!trigger || !rootRef.current) return;
      trigger.measureLayout(rootRef.current, (x, y, width, height) =>
        setActive({ key, payload, anchor: { x, y, width, height }, trigger, pinned }),
      );
    },
    [cancelClose, rootRef],
  );

  const actions = useMemo<PopoverActions>(
    () => ({
      hoverOpen(key, payload, trigger) {
        if (!INLINE_POPOVER) return;
        const current = activeRef.current;
        if (current?.pinned) {
          if (current.key === key) cancelClose();
          return;
        }
        if (current?.key === key) {
          cancelClose();
          return;
        }
        openMeasured(key, payload, trigger, false);
      },
      pressToggle(key, payload, trigger) {
        cancelClose();
        const current = activeRef.current;
        if (current?.key === key) {
          setActive(current.pinned ? null : { ...current, pinned: true });
          return;
        }
        openMeasured(key, payload, trigger, true);
      },
      closeSoon() {
        if (!INLINE_POPOVER || activeRef.current?.pinned) return;
        cancelClose();
        closeTimer.current = setTimeout(
          () => setActive((prev) => (prev?.pinned ? prev : null)),
          DELAY_MS.closePopover,
        );
      },
      keepOpen: cancelClose,
    }),
    [cancelClose, openMeasured],
  );
  return { active, actions, close };
}

/** Owns the shared segment popover and the reset-credit confirm. */
export function SegmentPopoverRoot({
  theme,
  now,
  displayMode = "remaining",
  refresh,
  onRedeemed,
  children,
}: {
  readonly theme: PluginTheme;
  readonly now: number;
  readonly displayMode?: LimitDisplayMode;
  readonly refresh?: AccountRefresh;
  readonly onRedeemed: (reportId?: string) => void;
  readonly children: ReactNode;
}) {
  const rootRef = useRef<View>(null);
  const floatingRef = useRef<View>(null);
  const [width, setWidth] = useState(0);
  const { active, actions, close } = usePopover(rootRef, floatingRef);
  const [confirming, setConfirming] = useState<Redemption | null>(null);
  const handleRootLayout = useCallback((event: { nativeEvent: { layout: { width: number } } }) => {
    const next = event.nativeEvent.layout.width;
    setWidth((prev) => (prev === next ? prev : next));
  }, []);
  const handleCloseConfirm = useCallback(() => setConfirming(null), []);
  const details = active ? (
    <SegmentDetails
      theme={theme}
      details={segmentDetails(active.payload.member, active.payload.reset, now, displayMode)}
      driver={active.payload.member.account.driver}
      busy={refresh?.busy ?? false}
      onRefresh={
        refresh && active.payload.member.account.reportId
          ? () => {
              close();
              refresh.run(active.payload.member.account.reportId!);
            }
          : undefined
      }
      onRedeem={(choice) => {
        close();
        setConfirming({ choice, reportId: active.payload.member.account.reportId });
      }}
    />
  ) : null;
  return (
    <PopoverActionsContext value={actions}>
      <PopoverOpenKeyContext value={active?.key ?? null}>
        <View ref={rootRef} onLayout={handleRootLayout}>
          {children}
          {active && INLINE_POPOVER ? (
            <Floating
              floatingRef={floatingRef}
              theme={theme}
              anchor={active.anchor}
              containerWidth={width}
              onHover={actions.keepOpen}
              onLeave={actions.closeSoon}
            >
              {details}
            </Floating>
          ) : null}
        </View>
        {active && !INLINE_POPOVER ? (
          <Modal
            title={active.payload.member.account.providerLabel}
            open
            onOpenChange={(open) => !open && close()}
          >
            <Modal.Content>{details}</Modal.Content>
          </Modal>
        ) : null}
        <ResetCreditConfirm
          theme={theme}
          redemption={confirming}
          onClose={handleCloseConfirm}
          onRedeemed={onRedeemed}
        />
      </PopoverOpenKeyContext>
    </PopoverActionsContext>
  );
}

function Floating({
  floatingRef,
  theme,
  anchor,
  containerWidth,
  onHover,
  onLeave,
  children,
}: {
  readonly floatingRef: RefObject<View | null>;
  readonly theme: PluginTheme;
  readonly anchor: Rect;
  readonly containerWidth: number;
  readonly onHover: () => void;
  readonly onLeave: () => void;
  readonly children: ReactNode;
}) {
  const role = roles(theme);
  const [height, setHeight] = useState(0);
  const width = Math.min(POPOVER_WIDTH, containerWidth);
  const place = popoverPlacement(anchor, { width, height }, containerWidth);
  return (
    <Pressable
      ref={floatingRef}
      testID="segment-popover"
      onHoverIn={onHover}
      onHoverOut={onLeave}
      onLayout={(event) => {
        const next = event.nativeEvent.layout.height;
        setHeight((prev) => (prev === next ? prev : next));
      }}
      style={{
        position: "absolute",
        zIndex: 50,
        left: place.left,
        top: place.top,
        width,
        // Hidden for the first frame, until its height is known.
        opacity: height > 0 ? 1 : 0,
        padding: space(3),
        borderRadius: RADIUS.xl,
        borderWidth: 1,
        borderColor: withAlpha(role.border, 0.5),
        ...glassStyle(role.background, true),
        shadowColor: "#000",
        shadowOpacity: 0.12,
        shadowRadius: 16,
        shadowOffset: { width: 0, height: 4 },
        cursor: "auto",
      }}
    >
      {children}
    </Pressable>
  );
}

/** A progress-bar segment that opens the shared popover on hover (web) and pins/toggles on press. */
export const SegmentTrigger = memo(function SegmentTrigger({
  payload,
  label,
  style,
  openStyle,
  children,
}: {
  readonly payload: SegmentPayload;
  readonly label: string;
  readonly style: StyleProp<ViewStyle>;
  readonly openStyle?: StyleProp<ViewStyle>;
  readonly children: ReactNode;
}) {
  const actions = use(PopoverActionsContext);
  const openKey = use(PopoverOpenKeyContext);
  const ref = useRef<View>(null);
  const key = payloadKey(payload);
  const isOpen = openKey === key;
  const handleHoverIn = useCallback(
    () => actions?.hoverOpen(key, payload, ref.current),
    [actions, key, payload],
  );
  const handleHoverOut = useCallback(() => actions?.closeSoon(), [actions]);
  const handlePress = useCallback(
    () => actions?.pressToggle(key, payload, ref.current),
    [actions, key, payload],
  );
  return (
    <Pressable
      ref={ref}
      accessibilityRole="button"
      accessibilityLabel={label}
      aria-expanded={isOpen}
      onHoverIn={handleHoverIn}
      onHoverOut={handleHoverOut}
      onPress={handlePress}
      style={[style, isOpen ? openStyle : null]}
    >
      {children}
    </Pressable>
  );
});

function Row({
  theme,
  label,
  children,
}: {
  readonly theme: PluginTheme;
  readonly label: string;
  readonly children: ReactNode;
}) {
  const role = roles(theme);
  return (
    <View style={{ flexDirection: "row", columnGap: GAP.group }}>
      <Text
        style={{ width: 72, color: role.muted, ...TEXT.xs, lineHeight: 18 }}
      >
        {label}
      </Text>
      <Text
        style={{
          flex: 1,
          minWidth: 0,
          color: role.foreground,
          ...TEXT.xs,
          lineHeight: 18,
          fontVariant: TABULAR,
        }}
      >
        {children}
      </Text>
    </View>
  );
}

function Section({
  theme,
  first = false,
  children,
}: {
  readonly theme: PluginTheme;
  readonly first?: boolean;
  readonly children: ReactNode;
}) {
  return (
    <View
      style={{
        gap: GAP.inline,
        ...(first
          ? {}
          : { borderTopWidth: 1, borderTopColor: roles(theme).border, paddingTop: space(3) }),
      }}
    >
      {children}
    </View>
  );
}

function SmallButton({
  theme,
  label,
  onPress,
  disabled = false,
  primary = false,
  push = false,
}: {
  readonly theme: PluginTheme;
  readonly label: string;
  readonly onPress: () => void;
  readonly disabled?: boolean;
  readonly primary?: boolean;
  /** Push to the end of its row. */
  readonly push?: boolean;
}) {
  const role = roles(theme);
  const [hovered, setHovered] = useState(false);
  return (
    <Pressable
      accessibilityRole="button"
      disabled={disabled}
      onPress={onPress}
      onHoverIn={() => setHovered(true)}
      onHoverOut={() => setHovered(false)}
      style={({ pressed }) => ({
        marginLeft: push ? "auto" : 0,
        paddingHorizontal: space(2),
        paddingVertical: space(1),
        borderRadius: RADIUS.md,
        borderWidth: 1,
        borderColor: primary ? role.foreground : role.border,
        backgroundColor: primary
          ? role.foreground
          : hovered || pressed
            ? role.highlight
            : role.container,
        opacity: disabled ? 0.5 : 1,
      })}
    >
      <Text
        style={{
          color: primary ? role.background : role.foreground,
          ...TEXT.xs,
          fontWeight: WEIGHT.medium,
        }}
      >
        {label}
      </Text>
    </Pressable>
  );
}

/** T3's segment popover: who the account is, how much is left and when it comes back, and its banked resets. */
function SegmentDetails({
  theme,
  details,
  driver,
  busy,
  onRefresh,
  onRedeem,
}: {
  readonly theme: PluginTheme;
  readonly details: SegmentDetailModel;
  readonly driver: string;
  readonly busy: boolean;
  readonly onRefresh: (() => void) | undefined;
  readonly onRedeem: (choice: ResetCreditChoice) => void;
}) {
  const role = roles(theme);
  const muted = { color: role.muted, ...TEXT.xs } as const;
  return (
    <View style={{ gap: GAP.group }}>
      <Section theme={theme} first>
        <View style={{ flexDirection: "row", alignItems: "center", gap: GAP.related }}>
          <ProviderMark provider={knownProvider(driver)} size={ICON["4"]} theme={theme} />
          <Text
            numberOfLines={1}
            style={{
              flexShrink: 1,
              color: role.foreground,
              ...TEXT.sm,
              fontWeight: WEIGHT.medium,
            }}
          >
            {details.title}
          </Text>
        </View>
        {details.email ? (
          <Text numberOfLines={1} style={muted}>
            <RedactedText key={details.email} value={details.email} />
          </Text>
        ) : null}
      </Section>
      {[details.account, details.window].map((rows) =>
        rows.length > 0 ? (
          <Section key={rows[0]!.label} theme={theme}>
            {rows.map(({ label, value }) => (
              <Row key={label} theme={theme} label={label}>
                {value}
              </Row>
            ))}
          </Section>
        ) : null,
      )}
      {details.choices.length > 0 ? (
        <Section theme={theme}>
          {details.choices.map((choice) => (
            <View key={choice.key} style={{ flexDirection: "row", alignItems: "center", gap: GAP.group }}>
              <Text style={[muted, { flexShrink: 1, fontVariant: TABULAR }]}>{choice.summary}</Text>
              <SmallButton theme={theme} push label="Use" onPress={() => onRedeem(choice)} />
            </View>
          ))}
        </Section>
      ) : null}
      {onRefresh ? (
        <Section theme={theme}>
          <View style={{ flexDirection: "row" }}>
            <SmallButton
              theme={theme}
              push
              label="Refresh account"
              disabled={busy}
              onPress={onRefresh}
            />
          </View>
        </Section>
      ) : null}
    </View>
  );
}

/** A confirmed credit and the account whose figures it changes. */
interface Redemption {
  readonly choice: ResetCreditChoice;
  readonly reportId: string | undefined;
}

/** Redemption spends a credit, so it always asks first. */
function ResetCreditConfirm({
  theme,
  redemption,
  onClose,
  onRedeemed,
}: {
  readonly theme: PluginTheme;
  readonly redemption: Redemption | null;
  readonly onClose: () => void;
  readonly onRedeemed: (reportId?: string) => void;
}) {
  const choice = redemption?.choice ?? null;
  const redeem = useUsageBackend().redeemResetCredit;
  const toast = useToast();
  const attempt = useRef<RedeemAttempt | null>(null);
  const mutation = useMutation({
    mutationFn: ({ choice: target }: Redemption) => {
      attempt.current = redeemAttempt(attempt.current, target, Math.random);
      return redeem({
        provider: target.provider,
        email: target.email,
        creditId: target.creditId,
        requestId: attempt.current.requestId,
      });
    },
    onSuccess: ({ outcome }, { reportId }) => {
      attempt.current = null;
      toast.show(outcomeText(outcome), { variant: outcome === "reset" ? "success" : "info" });
      onClose();
      onRedeemed(reportId);
    },
    onError: (error) => toast.error(resetCreditFailureText(error)),
  });
  return (
    <Modal
      title="Use a reset credit?"
      open={redemption !== null}
      onOpenChange={(open) => !open && !mutation.isPending && onClose()}
    >
      <Modal.Content>
        <Text style={{ color: roles(theme).foreground, ...TEXT.sm }}>
          {choice?.confirmDescription}
        </Text>
        <View style={{ flexDirection: "row", justifyContent: "flex-end", gap: GAP.related }}>
          <SmallButton
            theme={theme}
            label="Cancel"
            disabled={mutation.isPending}
            onPress={onClose}
          />
          <SmallButton
            theme={theme}
            primary
            label={mutation.isPending ? "Using…" : "Use reset"}
            disabled={mutation.isPending || redemption === null}
            onPress={() => redemption && mutation.mutate(redemption)}
          />
        </View>
      </Modal.Content>
    </Modal>
  );
}
