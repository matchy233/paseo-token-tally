// Ported from T3 Code (MIT, Copyright (c) 2026 T3 Tools Inc.): SegmentPopover, the shared segment
// popover and the reset-credit confirm of apps/web/src/components/usage/UsageLimitsPooled.tsx and
// UsageLimits.tsx. Paseo gives plugin screens no anchored popover, so this one is drawn in place.
import type { PluginTheme } from "@getpaseo/plugin";
import { useRpc } from "@getpaseo/plugin/client";
import { Modal, useToast } from "@getpaseo/plugin/client/ui";
import { useMutation } from "@tanstack/react-query";
import {
  createContext,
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
import { redeemResetCredit } from "../shared/resetCredits.js";
import { glassStyle, withAlpha } from "./glass.js";
import { RedactedText } from "./RedactedText.js";
import type { LimitPoolMember, LimitPoolReset } from "./limits.js";
import { useT } from "./messages.js";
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
import { TABULAR, TEXT, WEIGHT } from "./scale.js";

const POPOVER_WIDTH = 288;
/** Long enough to cross the 6px gap from a segment into its popover. */
const HOVER_CLOSE_MS = 150;
const HOVERABLE = Platform.OS === "web";

export interface SegmentPayload {
  readonly member: LimitPoolMember;
  readonly reset: LimitPoolReset | undefined;
}

interface Anchored {
  readonly key: string;
  readonly payload: SegmentPayload;
  readonly anchor: Rect;
}

interface PopoverControls {
  readonly openKey: string | null;
  open(key: string, payload: SegmentPayload, trigger: View | null): void;
  closeSoon(): void;
  keepOpen(): void;
}

const PopoverContext = createContext<PopoverControls | null>(null);

const payloadKey = ({ member }: SegmentPayload) =>
  `${member.account.key}:${member.window.kind}:${member.window.id}`;

/** The one popover every segment shares: opening another segment moves it, leaving both closes it. */
function usePopover(rootRef: RefObject<View | null>) {
  const [active, setActive] = useState<Anchored | null>(null);
  const closeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const keepOpen = useCallback(() => {
    if (closeTimer.current) clearTimeout(closeTimer.current);
    closeTimer.current = null;
  }, []);
  useEffect(() => keepOpen, [keepOpen]);
  const controls = useMemo<PopoverControls>(
    () => ({
      openKey: active?.key ?? null,
      open(key, payload, trigger) {
        keepOpen();
        if (!trigger || !rootRef.current) return;
        trigger.measureLayout(rootRef.current, (x, y, width, height) =>
          setActive({ key, payload, anchor: { x, y, width, height } }),
        );
      },
      closeSoon() {
        keepOpen();
        closeTimer.current = setTimeout(() => setActive(null), HOVER_CLOSE_MS);
      },
      keepOpen,
    }),
    [active, keepOpen, rootRef],
  );
  const close = useCallback(() => {
    keepOpen();
    setActive(null);
  }, [keepOpen]);
  return { active, controls, close };
}

/** Owns the shared segment popover and the reset-credit confirm. */
export function SegmentPopoverRoot({
  theme,
  now,
  onRedeemed,
  children,
}: {
  readonly theme: PluginTheme;
  readonly now: number;
  readonly onRedeemed: () => void;
  readonly children: ReactNode;
}) {
  const { t } = useT();
  const rootRef = useRef<View>(null);
  const [width, setWidth] = useState(0);
  const { active, controls, close } = usePopover(rootRef);
  const [confirming, setConfirming] = useState<ResetCreditChoice | null>(null);
  const details = active ? (
    <SegmentDetails
      theme={theme}
      details={segmentDetails(active.payload.member, active.payload.reset, now, t)}
      driver={active.payload.member.account.driver}
      onRedeem={(choice) => {
        close();
        setConfirming(choice);
      }}
    />
  ) : null;
  return (
    <PopoverContext value={controls}>
      <View ref={rootRef} onLayout={(event) => setWidth(event.nativeEvent.layout.width)}>
        {children}
        {active && HOVERABLE ? (
          <Floating
            theme={theme}
            anchor={active.anchor}
            containerWidth={width}
            onHover={controls.keepOpen}
            onLeave={controls.closeSoon}
          >
            {details}
          </Floating>
        ) : null}
      </View>
      {active && !HOVERABLE ? (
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
        choice={confirming}
        onClose={() => setConfirming(null)}
        onRedeemed={onRedeemed}
      />
    </PopoverContext>
  );
}

function Floating({
  theme,
  anchor,
  containerWidth,
  onHover,
  onLeave,
  children,
}: {
  readonly theme: PluginTheme;
  readonly anchor: Rect;
  readonly containerWidth: number;
  readonly onHover: () => void;
  readonly onLeave: () => void;
  readonly children: ReactNode;
}) {
  const [height, setHeight] = useState(0);
  const width = Math.min(POPOVER_WIDTH, containerWidth);
  const place = popoverPlacement(anchor, { width, height }, containerWidth);
  return (
    <Pressable
      onHoverIn={onHover}
      onHoverOut={onLeave}
      onLayout={(event) => setHeight(event.nativeEvent.layout.height)}
      style={{
        position: "absolute",
        zIndex: 50,
        left: place.left,
        top: place.top,
        width,
        // Hidden for the first frame, until its height is known.
        opacity: height > 0 ? 1 : 0,
        padding: 12,
        borderRadius: 12,
        borderWidth: 1,
        borderColor: withAlpha(theme.colors.border, 0.5),
        ...glassStyle(theme.colors.surface0, true),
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

/** A segment or legend row that opens the shared popover: on hover where there is a pointer, on press everywhere. */
export function SegmentTrigger({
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
  const controls = use(PopoverContext);
  const ref = useRef<View>(null);
  const key = payloadKey(payload);
  const isOpen = controls?.openKey === key;
  return (
    <Pressable
      ref={ref}
      accessibilityRole="button"
      accessibilityLabel={label}
      aria-expanded={isOpen}
      onHoverIn={() => controls?.open(key, payload, ref.current)}
      onHoverOut={() => controls?.closeSoon()}
      onPress={() => controls?.open(key, payload, ref.current)}
      style={[style, isOpen ? openStyle : null]}
    >
      {children}
    </Pressable>
  );
}

function Row({
  theme,
  label,
  children,
}: {
  readonly theme: PluginTheme;
  readonly label: string;
  readonly children: ReactNode;
}) {
  return (
    <View style={{ flexDirection: "row", columnGap: 12 }}>
      <Text
        style={{ width: 72, color: theme.colors.foregroundMuted, ...TEXT.xs, lineHeight: 18 }}
      >
        {label}
      </Text>
      <Text
        style={{
          flex: 1,
          minWidth: 0,
          color: theme.colors.foreground,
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
        gap: 4,
        ...(first
          ? {}
          : { borderTopWidth: 1, borderTopColor: theme.colors.border, paddingTop: 10 }),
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
        paddingHorizontal: 10,
        paddingVertical: 4,
        borderRadius: 6,
        borderWidth: 1,
        borderColor: primary ? theme.colors.foreground : theme.colors.border,
        backgroundColor: primary
          ? theme.colors.foreground
          : hovered || pressed
            ? theme.colors.surface2
            : theme.colors.surface1,
        opacity: disabled ? 0.5 : 1,
      })}
    >
      <Text
        style={{
          color: primary ? theme.colors.surface0 : theme.colors.foreground,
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
  onRedeem,
}: {
  readonly theme: PluginTheme;
  readonly details: SegmentDetailModel;
  readonly driver: string;
  readonly onRedeem: (choice: ResetCreditChoice) => void;
}) {
  const { t } = useT();
  const muted = { color: theme.colors.foregroundMuted, ...TEXT.xs } as const;
  return (
    <View style={{ gap: 10 }}>
      <Section theme={theme} first>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
          <ProviderMark provider={knownProvider(driver)} size={16} theme={theme} />
          <Text
            numberOfLines={1}
            style={{
              flexShrink: 1,
              color: theme.colors.foreground,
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
            <View key={choice.key} style={{ flexDirection: "row", alignItems: "center", gap: 12 }}>
              <Text style={[muted, { flexShrink: 1, fontVariant: TABULAR }]}>{choice.summary}</Text>
              <SmallButton
                theme={theme}
                push
                label={t("limits.use")}
                onPress={() => onRedeem(choice)}
              />
            </View>
          ))}
        </Section>
      ) : null}
    </View>
  );
}

/** Redemption spends a credit, so it always asks first. */
function ResetCreditConfirm({
  theme,
  choice,
  onClose,
  onRedeemed,
}: {
  readonly theme: PluginTheme;
  readonly choice: ResetCreditChoice | null;
  readonly onClose: () => void;
  readonly onRedeemed: () => void;
}) {
  const { t } = useT();
  const redeem = useRpc(redeemResetCredit);
  const toast = useToast();
  const attempt = useRef<RedeemAttempt | null>(null);
  const mutation = useMutation({
    mutationFn: (target: ResetCreditChoice) => {
      attempt.current = redeemAttempt(attempt.current, target, Math.random);
      return redeem({
        provider: target.provider,
        email: target.email,
        creditId: target.creditId,
        requestId: attempt.current.requestId,
      });
    },
    onSuccess: ({ outcome }) => {
      attempt.current = null;
      toast.show(outcomeText(outcome, t), {
        variant: outcome === "reset" ? "success" : "info",
      });
      onClose();
      onRedeemed();
    },
    onError: (error) => toast.error(resetCreditFailureText(error, t)),
  });
  return (
    <Modal
      title={t("limits.useResetCredit")}
      open={choice !== null}
      onOpenChange={(open) => !open && !mutation.isPending && onClose()}
    >
      <Modal.Content>
        <Text style={{ color: theme.colors.foreground, ...TEXT.sm }}>
          {choice?.confirmDescription}
        </Text>
        <View style={{ flexDirection: "row", justifyContent: "flex-end", gap: 8 }}>
          <SmallButton
            theme={theme}
            label={t("common.cancel")}
            disabled={mutation.isPending}
            onPress={onClose}
          />
          <SmallButton
            theme={theme}
            primary
            label={mutation.isPending ? t("limits.using") : t("limits.useReset")}
            disabled={mutation.isPending || choice === null}
            onPress={() => choice && mutation.mutate(choice)}
          />
        </View>
      </Modal.Content>
    </Modal>
  );
}
