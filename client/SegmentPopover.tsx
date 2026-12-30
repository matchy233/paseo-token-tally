// Ported from T3 Code (MIT, Copyright (c) 2026 T3 Tools Inc.): SegmentPopover, the shared segment
// popover and the reset-credit confirm of apps/web/src/components/usage/UsageLimitsPooled.tsx and
// UsageLimits.tsx. Paseo gives plugin screens no anchored popover, so this one is drawn in place.
import type { PluginTheme } from "@getpaseo/plugin";
import { Modal, useToast } from "@getpaseo/plugin/client/ui";
import { useMutation } from "@tanstack/react-query";
import {
  createContext,
  type ReactNode,
  type RefObject,
  use,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { type LayoutChangeEvent, Platform, Pressable, Text, View } from "react-native";
import type { Point, Size } from "./chart.js";
import { webDocument, webElement } from "./dom.js";
import type { SegmentPayload } from "./limitCards.js";
import { type LimitDisplayMode, paceDisplayPercent, shownPercent } from "./limits.js";
import { formatResetsIn } from "./limitsCopy.js";
import { knownProvider, ProviderMark } from "./providers.js";
import { RedactedText } from "./RedactedText.js";
import {
  formatUpcoming,
  newRequestId,
  OUTCOME_TEXT,
  type ResetCreditChoice,
  resetCreditChoices,
  resetCreditFailureText,
} from "./resetCredits.js";
import { DELAY_MS, GAP, ICON, RADIUS, roles, space } from "./scale.js";
import { figures, font, row, spread } from "./style.js";
import { floatingSurface } from "./surfaces.js";
import { textStyles, useHover } from "./ui.js";
import { useUsageBackend } from "./usageBackend.js";
import type { LimitsData } from "./useLimitsData.js";

const POPOVER_WIDTH = 288;
const POPOVER_GAP = space(2);
/** Native shows a sheet instead. */
const INLINE = Platform.OS === "web";

interface Anchored {
  readonly key: string;
  readonly payload: SegmentPayload;
  readonly anchor: Point & Size;
  readonly trigger: View;
  /** Opened or kept by a press, so it stays when the pointer leaves. */
  readonly pinned: boolean;
}

/** The one popover every segment shares: it opens on hover, and a press pins it or lets it go. */
function usePopover(root: RefObject<View | null>, floating: RefObject<View | null>) {
  const [active, setActive] = useState<Anchored | null>(null);
  const latest = useRef(active);
  latest.current = active;
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const actions = useMemo(() => {
    const keepOpen = () => clearTimeout(timer.current);
    const open = (key: string, payload: SegmentPayload, trigger: View | null, pinned: boolean) => {
      keepOpen();
      if (!trigger || !root.current) return;
      trigger.measureLayout(root.current, (x, y, width, height) =>
        setActive({ key, payload, anchor: { x, y, width, height }, trigger, pinned }),
      );
    };
    return {
      keepOpen,
      close: () => {
        keepOpen();
        setActive(null);
      },
      hover: (key: string, payload: SegmentPayload, trigger: View | null) => {
        const current = latest.current;
        if (current?.key === key) keepOpen();
        else if (INLINE && !current?.pinned) open(key, payload, trigger, false);
      },
      press: (key: string, payload: SegmentPayload, trigger: View | null) => {
        const current = latest.current;
        if (current?.key !== key) return open(key, payload, trigger, true);
        keepOpen();
        setActive(current.pinned ? null : { ...current, pinned: true });
      },
      /** The pointer may be crossing the gap between a segment and its popover. */
      closeSoon: () => {
        if (latest.current?.pinned) return;
        keepOpen();
        timer.current = setTimeout(
          () => setActive((shown) => (shown?.pinned ? shown : null)),
          DELAY_MS.closePopover,
        );
      },
    };
  }, [root]);
  useEffect(() => actions.keepOpen, [actions]);

  useEffect(() => {
    const page = active && webDocument();
    if (!page) return;
    const onPointerDown = ({ target }: PointerEvent) => {
      const inside = (view: View | null) =>
        target instanceof Node && webElement(view)?.contains(target);
      if (!inside(floating.current) && !inside(active.trigger)) actions.close();
    };
    const onKeyDown = ({ key }: KeyboardEvent) => {
      if (key === "Escape") actions.close();
    };
    page.addEventListener("pointerdown", onPointerDown, true);
    page.addEventListener("keydown", onKeyDown);
    return () => {
      page.removeEventListener("pointerdown", onPointerDown, true);
      page.removeEventListener("keydown", onKeyDown);
    };
  }, [active, actions, floating]);
  return { active, actions };
}

type Popover = ReturnType<typeof usePopover>["actions"] & { readonly openKey: string | undefined };
const PopoverContext = createContext<Popover | null>(null);

/** Owns the shared segment popover and the reset-credit confirm. */
export function SegmentPopoverRoot({
  theme,
  now,
  displayMode,
  refresh,
  onRedeemed,
  children,
}: {
  readonly theme: PluginTheme;
  readonly now: number;
  readonly displayMode: LimitDisplayMode;
  readonly refresh: LimitsData["accountRefresh"];
  readonly onRedeemed: LimitsData["redeemed"];
  readonly children: ReactNode;
}) {
  const root = useRef<View>(null);
  const floating = useRef<View>(null);
  const [width, setWidth] = useState(0);
  const { active, actions } = usePopover(root, floating);
  const [redemption, setRedemption] = useState<Redemption | null>(null);
  const openKey = active?.key;
  const popover = useMemo(() => ({ ...actions, openKey }), [actions, openKey]);
  const account = active?.payload.member.account;
  const reportId = account?.reportId;
  const details = active && (
    <SegmentDetails
      theme={theme}
      payload={active.payload}
      now={now}
      displayMode={displayMode}
      busy={refresh.busy}
      onRefresh={
        reportId &&
        (() => {
          actions.close();
          refresh.run(reportId);
        })
      }
      onRedeem={(choice) => {
        actions.close();
        setRedemption({ choice, reportId });
      }}
    />
  );
  return (
    <PopoverContext value={popover}>
      <View ref={root} onLayout={({ nativeEvent }) => setWidth(nativeEvent.layout.width)}>
        {children}
        {active && INLINE ? (
          <Floating
            theme={theme}
            view={floating}
            anchor={active.anchor}
            room={width}
            onHoverIn={actions.keepOpen}
            onHoverOut={actions.closeSoon}
          >
            {details}
          </Floating>
        ) : null}
      </View>
      {account && !INLINE ? (
        <Modal
          title={account.providerLabel}
          open
          onOpenChange={(open) => (open ? undefined : actions.close())}
        >
          <Modal.Content>{details}</Modal.Content>
        </Modal>
      ) : null}
      <ResetCreditConfirm
        theme={theme}
        redemption={redemption}
        onClose={() => setRedemption(null)}
        onRedeemed={onRedeemed}
      />
    </PopoverContext>
  );
}

/** Centred above the segment, or below it where there is no room, and within the cards. */
function placeOf(anchor: Point & Size, { width, height }: Size, room: number) {
  const centred = anchor.x + (anchor.width - width) / 2;
  const above = anchor.y - POPOVER_GAP - height;
  return {
    left: Math.max(0, Math.min(centred, room - width)),
    top: above >= 0 ? above : anchor.y + anchor.height + POPOVER_GAP,
  };
}

function Floating({
  theme,
  view,
  anchor,
  room,
  onHoverIn,
  onHoverOut,
  children,
}: {
  readonly theme: PluginTheme;
  readonly view: RefObject<View | null>;
  readonly anchor: Point & Size;
  readonly room: number;
  readonly onHoverIn: () => void;
  readonly onHoverOut: () => void;
  readonly children: ReactNode;
}) {
  const [height, setHeight] = useState(0);
  const width = Math.min(POPOVER_WIDTH, room);
  return (
    <Pressable
      ref={view}
      testID="segment-popover"
      onHoverIn={onHoverIn}
      onHoverOut={onHoverOut}
      onLayout={({ nativeEvent }) => setHeight(nativeEvent.layout.height)}
      style={{
        ...floatingSurface(roles(theme), "segment"),
        position: "absolute",
        ...placeOf(anchor, { width, height }, room),
        width,
        // Hidden for the first frame, until its height is known.
        opacity: height > 0 ? 1 : 0,
        padding: space(3),
        cursor: "auto",
      }}
    >
      {children}
    </Pressable>
  );
}

/** A segment of a pool's bar, which opens the shared popover. */
export function SegmentTrigger({
  theme,
  payload,
  label,
  height,
  onLayout,
  children,
}: {
  readonly theme: PluginTheme;
  readonly payload: SegmentPayload;
  readonly label: string;
  readonly height: number;
  readonly onLayout: (event: LayoutChangeEvent) => void;
  readonly children: ReactNode;
}) {
  const { openKey, hover, press, closeSoon } = use(PopoverContext)!;
  const trigger = useRef<View>(null);
  const { account, window } = payload.member;
  const key = `${account.key}:${window.kind}:${window.id}`;
  const open = openKey === key;
  return (
    <Pressable
      ref={trigger}
      accessibilityRole="button"
      accessibilityLabel={label}
      aria-expanded={open}
      onLayout={onLayout}
      onHoverIn={() => hover(key, payload, trigger.current)}
      onHoverOut={closeSoon}
      onPress={() => press(key, payload, trigger.current)}
      style={{
        flex: 1,
        height,
        borderRadius: RADIUS.md,
        overflow: "hidden",
        ...(open && {
          outlineWidth: 1,
          outlineStyle: "solid",
          outlineColor: roles(theme).border,
          outlineOffset: -1,
        }),
      }}
    >
      {children}
    </Pressable>
  );
}

function SmallButton({
  theme,
  label,
  onPress,
  disabled = false,
  primary = false,
}: {
  readonly theme: PluginTheme;
  readonly label: string;
  readonly onPress: () => void;
  readonly disabled?: boolean;
  readonly primary?: boolean;
}) {
  const role = roles(theme);
  const [hovered, hover] = useHover();
  return (
    <Pressable
      accessibilityRole="button"
      disabled={disabled}
      onPress={onPress}
      {...hover}
      style={({ pressed }) => ({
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
      <Text style={font(primary ? role.background : role.foreground, "xs", "medium")}>{label}</Text>
    </Pressable>
  );
}

type Detail = readonly [label: string, value: string | false | null | undefined];

/** Who the account is, how much is left and when it comes back, and its banked resets. */
function SegmentDetails({
  theme,
  payload,
  now,
  displayMode,
  busy,
  onRefresh,
  onRedeem,
}: {
  readonly theme: PluginTheme;
  readonly payload: SegmentPayload;
  readonly now: number;
  readonly displayMode: LimitDisplayMode;
  readonly busy: boolean;
  readonly onRefresh: (() => void) | "" | undefined;
  readonly onRedeem: (choice: ResetCreditChoice) => void;
}) {
  const role = roles(theme);
  const { label } = textStyles(theme);
  const { account, window } = payload.member;
  const { email, resetCredits } = account;
  const { resetsAt } = window;
  const restores = payload.reset?.restoresPercent ?? 0;
  const pace = paceDisplayPercent(window, now, displayMode);
  const used = displayMode === "used";
  const accountRows: readonly Detail[] = [
    ["Plan", account.planLabel],
    ["Via", account.source],
  ];
  const windowRows: readonly Detail[] = [
    [used ? "Used" : "Left", `${shownPercent(window, displayMode)}%`],
    [
      "Resets",
      resetsAt && `${formatUpcoming(resetsAt, now)} · ${formatResetsIn(resetsAt, now, "in")}`,
    ],
    ["Even pace", pace !== null && `${pace}% ${used ? "used" : "left"} by now`],
    ["Restores", restores > 0 && `+${restores}% of pool`],
  ];
  const section = {
    gap: GAP.inline,
    borderTopWidth: 1,
    borderTopColor: role.border,
    paddingTop: space(3),
  } as const;
  return (
    <View style={{ gap: GAP.group }}>
      <View style={{ gap: GAP.inline }}>
        <View style={row(GAP.related)}>
          <ProviderMark provider={knownProvider(account.driver)} size={ICON["4"]} theme={theme} />
          <Text numberOfLines={1} style={font(role.foreground, "sm", "medium", { flexShrink: 1 })}>
            {/* The email gets its own line, so the title is the provider alone. */}
            {email ? account.providerLabel : account.displayName}
          </Text>
        </View>
        {email ? (
          <Text numberOfLines={1} style={label}>
            <RedactedText key={email} value={email} />
          </Text>
        ) : null}
      </View>
      {[accountRows, windowRows]
        .map((rows) => rows.filter(([, value]) => value))
        .filter((rows) => rows.length > 0)
        .map((rows) => (
          <View key={rows[0]![0]} style={section}>
            {rows.map(([name, value]) => (
              <View key={name} style={{ flexDirection: "row", gap: GAP.group }}>
                <Text style={[label, { width: 72, lineHeight: 18 }]}>{name}</Text>
                <Text
                  style={figures(role.foreground, "xs", undefined, { flex: 1, lineHeight: 18 })}
                >
                  {value}
                </Text>
              </View>
            ))}
          </View>
        ))}
      {resetCredits?.options.length ? (
        <View style={section}>
          {resetCreditChoices(resetCredits, now).map((choice) => (
            <View key={choice.key} style={spread(GAP.group)}>
              <Text style={figures(role.muted, "xs", undefined, { flexShrink: 1 })}>
                {choice.summary}
              </Text>
              <SmallButton theme={theme} label="Use" onPress={() => onRedeem(choice)} />
            </View>
          ))}
        </View>
      ) : null}
      {onRefresh ? (
        <View style={[section, { alignItems: "flex-end" }]}>
          <SmallButton theme={theme} label="Refresh account" disabled={busy} onPress={onRefresh} />
        </View>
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
  readonly onRedeemed: LimitsData["redeemed"];
}) {
  const { redeemResetCredit } = useUsageBackend();
  const toast = useToast();
  const attempt = useRef<{ readonly key: string; readonly requestId: string } | null>(null);
  const mutation = useMutation({
    mutationFn: ({ choice: { key, provider, email, creditId } }: Redemption) => {
      const credit = `${provider}:${email ?? ""}:${key}`;
      // A retry after a failure sends the same idempotency key, so it cannot spend a second credit.
      if (attempt.current?.key !== credit) {
        attempt.current = { key: credit, requestId: newRequestId() };
      }
      const { requestId } = attempt.current;
      return redeemResetCredit({ provider, email, creditId, requestId });
    },
    onSuccess: ({ outcome }, { reportId }) => {
      attempt.current = null;
      toast.show(OUTCOME_TEXT[outcome], { variant: outcome === "reset" ? "success" : "info" });
      onClose();
      onRedeemed(reportId);
    },
    onError: (error) => toast.error(resetCreditFailureText(error)),
  });
  const busy = mutation.isPending;
  return (
    <Modal
      title="Use a reset credit?"
      open={redemption !== null}
      onOpenChange={(open) => (open || busy ? undefined : onClose())}
    >
      <Modal.Content>
        <Text style={textStyles(theme).body}>{redemption?.choice.confirmDescription}</Text>
        <View style={{ flexDirection: "row", justifyContent: "flex-end", gap: GAP.related }}>
          <SmallButton theme={theme} label="Cancel" disabled={busy} onPress={onClose} />
          <SmallButton
            theme={theme}
            primary
            label={busy ? "Using…" : "Use reset"}
            disabled={busy || redemption === null}
            onPress={() => redemption && mutation.mutate(redemption)}
          />
        </View>
      </Modal.Content>
    </Modal>
  );
}
