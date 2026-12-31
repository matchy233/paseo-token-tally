// Ported from T3 Code (MIT, Copyright (c) 2026 T3 Tools Inc.): PoolBar, SegmentTriggers and the
// legend of apps/web/src/components/usage/UsageLimitsPooled.tsx, with the bar of UsageLimits.tsx.
import type { PluginTheme } from "@getpaseo/plugin";
import { Icon } from "@getpaseo/plugin/client/ui";
import { memo, useMemo } from "react";
import { Text, View } from "react-native";
import { withAlpha } from "./glass.js";
import { hatchWidthPercent, paceMark } from "./limitBar.js";
import {
  creditCount,
  poolBarLayout,
  type PoolSlot,
  type SegmentPayload,
  segmentLabel,
} from "./limitCards.js";
import {
  type LimitDisplayMode,
  type LimitPoolMember,
  type LimitPoolWindow,
  paceDisplayPercent,
  shownPercent,
} from "./limits.js";
import { formatResetsIn } from "./limitsCopy.js";
import { SensitiveText } from "./RedactedText.js";
import { GAP, ICON, RADIUS, roles, space, WEIGHT } from "./scale.js";
import { SegmentTrigger } from "./SegmentPopover.js";
import { COVER, figures, font, row } from "./style.js";
import { HatchFill } from "./SvgIconLeaf.js";
import { CENTERED_STATE, useMeasuredWidth } from "./ui.js";

const FILL_OPACITY = 0.35;
const HATCH_OPACITY = 0.2;
const UPRIGHT = { position: "absolute", top: 0, bottom: 0 } as const;

/** What every part of a window's card is drawn with. */
export interface LimitLook {
  readonly theme: PluginTheme;
  /** The provider's. */
  readonly color: string;
  readonly now: number;
  readonly displayMode: LimitDisplayMode;
}

type MemberProps = LimitLook & { readonly member: LimitPoolMember };

function AccountShare({ theme, member, displayMode }: MemberProps) {
  const { foreground } = roles(theme);
  return (
    <>
      <Text numberOfLines={1} style={font(foreground, "labelStrong", { flexShrink: 1 })}>
        <SensitiveText text={member.account.displayName} />
      </Text>
      <Text
        style={figures(foreground, "labelStrong", { fontWeight: WEIGHT.semibold, flexShrink: 0 })}
      >
        {shownPercent(member.window, displayMode)}%
      </Text>
    </>
  );
}

function SlotNumber({ theme, slot }: { readonly theme: PluginTheme; readonly slot: PoolSlot }) {
  return (
    <Text
      style={figures(roles(theme).foreground, "axis", {
        fontWeight: WEIGHT.semibold,
        opacity: 0.8,
      })}
    >
      {slot.number}
    </Text>
  );
}

/** When the account refills, and its banked reset credits as T3's ticket. */
function Refill({ theme, member, now, chip = false }: MemberProps & { readonly chip?: boolean }) {
  const role = roles(theme);
  const refillIn = formatResetsIn(member.window.resetsAt, now, "refill");
  const credits = creditCount(member);
  if (chip && !refillIn && !credits) return null;
  return (
    <View
      testID={chip ? "limit-reset-chip" : undefined}
      style={row(space(1.5), {
        marginLeft: "auto",
        ...(chip && {
          paddingHorizontal: space(1.5),
          paddingVertical: space(0.5),
          borderRadius: RADIUS.sm,
          backgroundColor: withAlpha(role.background, 0.85),
        }),
      })}
    >
      {refillIn ? (
        <Text numberOfLines={1} style={figures(chip ? role.foreground : role.muted, "caption")}>
          {refillIn}
        </Text>
      ) : null}
      {refillIn && credits ? <Text style={figures(role.muted, "caption")}>·</Text> : null}
      {credits ? (
        <View style={row(space(0.5))}>
          <Icon name="Ticket" size={ICON["3"]} color={role.foreground} />
          <Text style={figures(role.foreground, "caption", { fontWeight: WEIGHT.semibold })}>
            {credits}
          </Text>
        </View>
      ) : null}
    </View>
  );
}

function PoolSegment({
  slot,
  payload,
  layout: { height, roomy, columnsPerRow, showAccountName },
  ...look
}: LimitLook & {
  readonly slot: PoolSlot;
  readonly payload: SegmentPayload;
  readonly layout: ReturnType<typeof poolBarLayout>;
}) {
  const { theme, color, now, displayMode } = look;
  const role = roles(theme);
  const { member, reset } = payload;
  const [width, onLayout] = useMeasuredWidth(`limit-pool-segment:${columnsPerRow}`);
  const shown = shownPercent(member.window, displayMode);
  const pace = paceMark(paceDisplayPercent(member.window, now, displayMode), width);
  const hatch =
    displayMode === "remaining"
      ? hatchWidthPercent(shown, member.refillPercent, reset !== undefined)
      : 0;
  return (
    <SegmentTrigger
      theme={theme}
      payload={payload}
      label={segmentLabel(member, now, displayMode)}
      height={height}
      onLayout={onLayout}
    >
      <View style={{ ...UPRIGHT, left: 0, width, backgroundColor: role.track }}>
        <View
          style={{
            ...UPRIGHT,
            left: 0,
            width: `${shown}%`,
            borderRadius: RADIUS.md,
            backgroundColor: color,
            opacity: FILL_OPACITY,
          }}
        />
        {hatch > 0 ? (
          <View style={{ ...UPRIGHT, right: 0, width: `${hatch}%`, overflow: "hidden" }}>
            <HatchFill
              color={color}
              width={(hatch / 100) * width}
              height={height}
              opacity={HATCH_OPACITY}
            />
          </View>
        ) : null}
      </View>
      {pace ? (
        <>
          <View
            style={{
              ...UPRIGHT,
              left: pace.gapStart,
              width: pace.gapEnd - pace.gapStart,
              backgroundColor: role.background,
            }}
          />
          <View
            style={{
              position: "absolute",
              top: 2,
              bottom: 2,
              left: pace.at - 1,
              width: 2,
              borderRadius: RADIUS.full,
              backgroundColor: role.foreground,
            }}
          />
        </>
      ) : null}
      {roomy ? (
        <View style={row(space(1.5), { flex: 1, paddingHorizontal: space(2) })}>
          {showAccountName ? <AccountShare {...look} member={member} /> : null}
          <Refill {...look} member={member} chip />
        </View>
      ) : (
        <View style={{ ...CENTERED_STATE, flex: 1 }}>
          <SlotNumber theme={theme} slot={slot} />
        </View>
      )}
    </SegmentTrigger>
  );
}

/** Below the bar on narrow pools, one static line per segment number (non-interactive). */
function LegendRow({ slot, member, ...look }: MemberProps & { readonly slot: PoolSlot }) {
  const { theme, color } = look;
  return (
    <View style={row(space(1.5), { minHeight: space(7), paddingHorizontal: space(2) })}>
      <View style={{ ...CENTERED_STATE, width: space(4), height: space(4) }}>
        <View
          style={{
            ...COVER,
            borderRadius: RADIUS.sm,
            backgroundColor: color,
            opacity: FILL_OPACITY,
          }}
        />
        <SlotNumber theme={theme} slot={slot} />
      </View>
      <AccountShare {...look} member={member} />
      <Refill {...look} member={member} />
    </View>
  );
}

export const PoolBar = memo(function PoolBar({
  pool,
  ...look
}: LimitLook & { readonly pool: LimitPoolWindow }) {
  const [width, onLayout] = useMeasuredWidth(`limit-pool-bar:${pool.columns.length}`);
  const layout = useMemo(() => poolBarLayout(pool, width), [pool, width]);
  return (
    <View onLayout={onLayout} style={{ gap: GAP.inline }}>
      {layout.rows.map((slots, index) => (
        <View key={index} style={row(GAP.inline)}>
          {slots.map((slot) =>
            slot.payload ? (
              <PoolSegment
                {...look}
                key={slot.key}
                slot={slot}
                payload={slot.payload}
                layout={layout}
              />
            ) : (
              <View key={slot.key} style={{ flex: 1 }} />
            ),
          )}
        </View>
      ))}
      {layout.legend.map((slot) => (
        <LegendRow {...look} key={slot.key} slot={slot} member={slot.payload!.member} />
      ))}
    </View>
  );
});
