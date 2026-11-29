// Ported from T3 Code (MIT, Copyright (c) 2026 T3 Tools Inc.):
// apps/web/src/components/usage/UsageLimitsPooled.tsx and UsageLimits.tsx (pooled limit cards).
import type { PluginTheme } from "@getpaseo/plugin";
import { Icon } from "@getpaseo/plugin/client/ui";
import { useCallback, useMemo, useState, type ReactNode } from "react";
import { Text, View, type LayoutChangeEvent } from "react-native";
import type { UsageProvider } from "../shared/usage.js";
import { ArrangedCards } from "./ArrangedCards.js";
import type { LimitBalance, ProviderUsage } from "./limitAccounts.js";
import {
  cardLayout,
  creditCount,
  limitsModel,
  nextRefill,
  poolBarLayout,
  segmentLabel,
  type ResetCreditList,
} from "./limitCards.js";
import {
  hatchCanvasSide,
  hatchSvg,
  hatchWidthPercent,
  paceMark,
  type PaceMark,
} from "./limitBar.js";
import {
  displayLimitWindows,
  paceRemainingPercent,
  remainingPercent,
  type LimitPace,
  type LimitPool,
  type LimitPoolMember,
  type LimitPoolWindow,
} from "./limits.js";
import { SensitiveText } from "./RedactedText.js";
import { SegmentPopoverRoot, SegmentTrigger, type SegmentPayload } from "./SegmentPopover.js";
import { formatDuration, formatResetsIn } from "./limitsCopy.js";
import { knownProvider, ProviderMark, providerColors } from "./providers.js";
import { TABULAR, textStyles } from "./ui.js";

const PACE: Record<LimitPace, { readonly icon: string; readonly label: string }> = {
  ahead: { icon: "TrendingUp", label: "Ahead of pace: spending faster than the window elapses" },
  on: { icon: "Gauge", label: "On pace with the window" },
  under: { icon: "TrendingDown", label: "Under pace: headroom left for the rest of the window" },
};

const SEGMENT_RADIUS = 6;
const FILL_OPACITY = 0.35;
const HATCH_OPACITY = 0.2;

function useWidth(): [number, (event: LayoutChangeEvent) => void] {
  const [width, setWidth] = useState(0);
  return [width, (event) => setWidth(event.nativeEvent.layout.width)];
}

function PaceIcon({ theme, pace }: { readonly theme: PluginTheme; readonly pace: LimitPace }) {
  return (
    <View accessible accessibilityRole="image" accessibilityLabel={PACE[pace].label}>
      <Icon name={PACE[pace].icon} size={14} color={theme.colors.foregroundMuted} />
    </View>
  );
}

function Hatch({
  color,
  width,
  height,
  percent,
}: {
  color: string;
  width: number;
  height: number;
  percent: number;
}) {
  const side = hatchCanvasSide((percent / 100) * width, height);
  return (
    <View
      style={{
        position: "absolute",
        right: 0,
        top: 0,
        bottom: 0,
        width: `${percent}%`,
        overflow: "hidden",
        opacity: HATCH_OPACITY,
      }}
    >
      <View style={{ position: "absolute", left: 0, top: 0, width: side, height: side }}>
        <Icon icon={{ svg: hatchSvg(side, height, color) }} size={side} color={color} />
      </View>
    </View>
  );
}

/** Track, fill and hatch, laid out over the full segment width. */
function SegmentLayers(props: {
  readonly theme: PluginTheme;
  readonly color: string;
  readonly width: number;
  readonly height: number;
  readonly remaining: number;
  readonly hatchPercent: number;
}) {
  const { theme, color, width, height, remaining, hatchPercent } = props;
  return (
    <View
      style={{
        position: "absolute",
        left: 0,
        top: 0,
        width,
        height,
        backgroundColor: theme.colors.surface2,
      }}
    >
      <View
        style={{
          position: "absolute",
          left: 0,
          top: 0,
          bottom: 0,
          width: `${remaining}%`,
          borderRadius: SEGMENT_RADIUS,
          backgroundColor: color,
          opacity: FILL_OPACITY,
        }}
      />
      {hatchPercent > 0 ? (
        <Hatch color={color} width={width} height={height} percent={hatchPercent} />
      ) : null}
    </View>
  );
}

/** Cuts a 6px transparent slot around the pace tick, as T3's clip-path does. */
function Gapped({
  mark,
  width,
  children,
}: {
  mark: PaceMark | null;
  width: number;
  children: ReactNode;
}) {
  if (!mark)
    return (
      <View style={{ position: "absolute", left: 0, top: 0, bottom: 0, width }}>{children}</View>
    );
  return (
    <>
      <View
        style={{
          position: "absolute",
          left: 0,
          top: 0,
          bottom: 0,
          width: mark.gapStart,
          overflow: "hidden",
        }}
      >
        {children}
      </View>
      <View
        style={{
          position: "absolute",
          left: mark.gapEnd,
          top: 0,
          bottom: 0,
          right: 0,
          overflow: "hidden",
        }}
      >
        <View style={{ position: "absolute", left: -mark.gapEnd, top: 0, bottom: 0, width }}>
          {children}
        </View>
      </View>
    </>
  );
}

/** "🎫 2": banked reset credits, as T3's ticket. */
function Tickets({
  theme,
  count,
  color,
}: {
  readonly theme: PluginTheme;
  readonly count: number;
  readonly color: string;
}) {
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 2 }}>
      <Icon name="Ticket" size={12} color={color} />
      <Text
        style={{ color, fontSize: 11, lineHeight: 16, fontWeight: "600", fontVariant: TABULAR }}
      >
        {count}
      </Text>
    </View>
  );
}

/** The refill countdown and the ticket count, separated by a dot when both show. */
function RefillAndTickets(props: {
  readonly theme: PluginTheme;
  readonly refillIn: string | null;
  readonly credits: number;
  readonly color: string;
  readonly dotColor: string;
}) {
  const { theme, refillIn, credits, color, dotColor } = props;
  const text = { fontSize: 11, lineHeight: 16, fontVariant: TABULAR } as const;
  return (
    <>
      {refillIn ? (
        <Text numberOfLines={1} style={[text, { color, flexShrink: 1 }]}>
          {refillIn}
        </Text>
      ) : null}
      {refillIn && credits ? <Text style={[text, { color: dotColor }]}>·</Text> : null}
      {credits ? <Tickets theme={theme} count={credits} color={theme.colors.foreground} /> : null}
    </>
  );
}

function ResetChip({
  theme,
  refillIn,
  credits,
}: {
  readonly theme: PluginTheme;
  readonly refillIn: string | null;
  readonly credits: number;
}) {
  return (
    <View
      style={{
        marginLeft: "auto",
        flexShrink: 1,
        minWidth: 0,
        overflow: "hidden",
        flexDirection: "row",
        alignItems: "center",
        gap: 6,
        borderRadius: 4,
        backgroundColor: theme.colors.surface0,
        paddingHorizontal: 6,
        paddingVertical: 2,
      }}
    >
      <RefillAndTickets
        theme={theme}
        refillIn={refillIn}
        credits={credits}
        color={theme.colors.foreground}
        dotColor={theme.colors.foregroundMuted}
      />
    </View>
  );
}

/** The account's name and its remaining share, as segments and legend rows show them. */
function AccountShare({
  theme,
  member,
}: {
  readonly theme: PluginTheme;
  readonly member: LimitPoolMember;
}) {
  const strong = { color: theme.colors.foreground, fontSize: 12, lineHeight: 16 } as const;
  return (
    <>
      <Text numberOfLines={1} style={[strong, { fontWeight: "500", flexShrink: 1 }]}>
        <SensitiveText text={member.account.displayName} />
      </Text>
      <Text style={[strong, { fontWeight: "600", fontVariant: TABULAR }]}>
        {remainingPercent(member.window)}%
      </Text>
    </>
  );
}

function SegmentNumber({ theme, index }: { readonly theme: PluginTheme; readonly index: number }) {
  return (
    <Text
      style={{
        color: theme.colors.foreground,
        opacity: 0.8,
        fontSize: 10,
        lineHeight: 14,
        fontWeight: "600",
        fontVariant: TABULAR,
      }}
    >
      {index}
    </Text>
  );
}

function PaceTick({
  theme,
  mark,
}: {
  readonly theme: PluginTheme;
  readonly mark: PaceMark | null;
}) {
  if (!mark) return null;
  return (
    <View
      style={{
        position: "absolute",
        top: 2,
        bottom: 2,
        left: mark.at - 1,
        width: 2,
        borderRadius: 1,
        backgroundColor: theme.colors.foreground,
      }}
    />
  );
}

function SegmentContent(props: {
  readonly theme: PluginTheme;
  readonly member: LimitPoolMember;
  readonly now: number;
  readonly showAccountName: boolean;
}) {
  const { theme, member, now, showAccountName } = props;
  const refillIn = formatResetsIn(member.window, now, "refill");
  const credits = creditCount(member);
  return (
    <View
      style={{
        flex: 1,
        flexDirection: "row",
        alignItems: "center",
        gap: 6,
        paddingHorizontal: 8,
        overflow: "hidden",
      }}
    >
      {showAccountName ? <AccountShare theme={theme} member={member} /> : null}
      {refillIn || credits ? (
        <ResetChip theme={theme} refillIn={refillIn} credits={credits} />
      ) : null}
    </View>
  );
}

function PoolSegment(props: {
  readonly theme: PluginTheme;
  readonly payload: SegmentPayload;
  readonly color: string;
  readonly now: number;
  readonly index: number;
  readonly roomy: boolean;
  readonly height: number;
  readonly showAccountName: boolean;
}) {
  const { theme, payload, color, now, roomy, height } = props;
  const { member } = payload;
  const [width, onLayout] = useWidth();
  const remaining = remainingPercent(member.window);
  const mark = paceMark(paceRemainingPercent(member.window, now), width);
  const hatchPercent = hatchWidthPercent(
    remaining,
    member.refillPercent,
    payload.reset !== undefined,
  );
  return (
    <SegmentTrigger
      payload={payload}
      label={segmentLabel(member, now)}
      style={{
        flex: 1,
        minWidth: 0,
        height,
        borderRadius: SEGMENT_RADIUS,
        overflow: "hidden",
        cursor: "pointer",
      }}
      openStyle={{
        outlineWidth: 1,
        outlineStyle: "solid",
        outlineColor: theme.colors.border,
        outlineOffset: -1,
      }}
    >
      <View
        onLayout={onLayout}
        style={{ position: "absolute", left: 0, right: 0, top: 0, bottom: 0 }}
      />
      {width > 0 ? (
        <Gapped mark={mark} width={width}>
          <SegmentLayers
            theme={theme}
            color={color}
            width={width}
            height={height}
            remaining={remaining}
            hatchPercent={hatchPercent}
          />
        </Gapped>
      ) : null}
      <PaceTick theme={theme} mark={mark} />
      {roomy ? (
        <SegmentContent
          theme={theme}
          member={member}
          now={now}
          showAccountName={props.showAccountName}
        />
      ) : (
        <View style={{ flex: 1, alignItems: "center", justifyContent: "center" }}>
          <SegmentNumber theme={theme} index={props.index} />
        </View>
      )}
    </SegmentTrigger>
  );
}

/** Below the bar on narrow pools, one line per segment number. */
function LegendRow(props: {
  readonly theme: PluginTheme;
  readonly payload: SegmentPayload;
  readonly color: string;
  readonly now: number;
  readonly index: number;
}) {
  const { theme, payload, color, now, index } = props;
  const { member } = payload;
  const refillIn = formatResetsIn(member.window, now, "refill");
  return (
    <SegmentTrigger
      payload={payload}
      label={segmentLabel(member, now)}
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: 6,
        paddingHorizontal: 8,
        paddingVertical: 4,
        borderRadius: 6,
      }}
      openStyle={{ backgroundColor: theme.colors.surface1 }}
    >
      <View
        style={{
          width: 16,
          height: 16,
          borderRadius: 4,
          alignItems: "center",
          justifyContent: "center",
        }}
      >
        <View
          style={{
            position: "absolute",
            left: 0,
            right: 0,
            top: 0,
            bottom: 0,
            borderRadius: 4,
            backgroundColor: color,
            opacity: FILL_OPACITY,
          }}
        />
        <SegmentNumber theme={theme} index={index} />
      </View>
      <AccountShare theme={theme} member={member} />
      <View
        style={{
          marginLeft: "auto",
          flexShrink: 0,
          flexDirection: "row",
          alignItems: "center",
          gap: 6,
        }}
      >
        <RefillAndTickets
          theme={theme}
          refillIn={refillIn}
          credits={creditCount(member)}
          color={theme.colors.foregroundMuted}
          dotColor={theme.colors.foregroundMuted}
        />
      </View>
    </SegmentTrigger>
  );
}

function PoolBar({
  theme,
  pool,
  color,
  now,
}: {
  theme: PluginTheme;
  pool: LimitPoolWindow;
  color: string;
  now: number;
}) {
  const [width, onLayout] = useWidth();
  const layout = poolBarLayout(pool, width);
  const payloadOf = (member: LimitPoolMember): SegmentPayload => ({
    member,
    reset: pool.resets.find((reset) => reset.member.account.key === member.account.key),
  });
  return (
    <View onLayout={onLayout} style={{ minWidth: 0, gap: 4 }}>
      <View style={{ flexDirection: "row", gap: 4 }}>
        {pool.columns.map((column, position) =>
          column.window ? (
            <PoolSegment
              key={column.account.key}
              theme={theme}
              payload={payloadOf(column)}
              color={color}
              now={now}
              index={position + 1}
              roomy={layout.roomy}
              height={layout.height}
              showAccountName={layout.showAccountName}
            />
          ) : (
            <View key={column.account.key} style={{ flex: 1, minWidth: 0 }} />
          ),
        )}
      </View>
      {layout.legend.map(({ member, index }) => (
        <LegendRow
          key={member.account.key}
          theme={theme}
          payload={payloadOf(member)}
          color={color}
          now={now}
          index={index}
        />
      ))}
    </View>
  );
}

function RefillLine({
  theme,
  pool,
  now,
}: {
  theme: PluginTheme;
  pool: LimitPoolWindow;
  now: number;
}) {
  const next = nextRefill(pool, now);
  if (!next) return null;
  return (
    <Text
      style={{
        color: theme.colors.foregroundMuted,
        fontSize: 12,
        lineHeight: 16,
        fontVariant: TABULAR,
      }}
    >
      <Text style={{ color: theme.colors.foreground, fontWeight: "500" }}>
        ↻ +{next.restoresPercent}%
      </Text>{" "}
      in {formatDuration(next.at - now)}
    </Text>
  );
}

function PoolWindowCard(props: {
  readonly theme: PluginTheme;
  readonly compact: boolean;
  readonly pool: LimitPoolWindow;
  readonly color: string;
  readonly now: number;
}) {
  const { theme, compact, pool, color, now } = props;
  const layout = cardLayout(compact);
  return (
    <View
      style={{
        flexDirection: layout.flexDirection,
        alignItems: layout.alignItems,
        columnGap: 24,
        rowGap: 12,
        padding: 16,
        borderRadius: 8,
        borderWidth: 1,
        borderColor: theme.colors.border,
      }}
    >
      <View style={{ width: layout.figuresWidth, gap: 4 }}>
        <Text
          style={{
            color: theme.colors.foreground,
            fontSize: 14,
            lineHeight: 20,
            fontWeight: "500",
          }}
        >
          {pool.label}
        </Text>
        <View style={{ flexDirection: "row", alignItems: "baseline", gap: 8 }}>
          <Text
            style={{
              color: theme.colors.foreground,
              fontSize: 30,
              lineHeight: 36,
              fontWeight: "600",
              fontVariant: TABULAR,
            }}
          >
            {pool.remainingPercent}%
          </Text>
          <Text style={{ color: theme.colors.foregroundMuted, fontSize: 14, lineHeight: 20 }}>
            left
          </Text>
          {pool.pace ? <PaceIcon theme={theme} pace={pool.pace} /> : null}
        </View>
        <RefillLine theme={theme} pool={pool} now={now} />
      </View>
      <View style={{ flex: layout.barFlex, minWidth: 0 }}>
        <PoolBar theme={theme} pool={pool} color={color} now={now} />
      </View>
    </View>
  );
}

/** The provider's mark and name above its cards, with the drag handle hanging to the left. */
function CardHeader(props: {
  readonly theme: PluginTheme;
  readonly driver: string;
  readonly handle: ReactNode;
  readonly children: ReactNode;
}) {
  const { theme, driver, handle, children } = props;
  return (
    <View accessibilityRole="header" style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
      {handle}
      <View style={{ width: 20, height: 20, alignItems: "center", justifyContent: "center" }}>
        <ProviderMark provider={knownProvider(driver)} size={16} theme={theme} />
      </View>
      <Text
        style={{
          color: theme.colors.foreground,
          fontSize: 14,
          lineHeight: 20,
          fontWeight: "500",
        }}
      >
        {children}
      </Text>
    </View>
  );
}

function PoolSection({
  theme,
  compact,
  pool,
  now,
  handle,
}: {
  theme: PluginTheme;
  compact: boolean;
  pool: LimitPool;
  now: number;
  handle: ReactNode;
}) {
  const provider = knownProvider(pool.driver);
  const color = provider ? providerColors(theme)[provider] : theme.colors.foreground;
  return (
    <View style={{ gap: 12 }}>
      <CardHeader theme={theme} driver={pool.driver} handle={handle}>
        {pool.label}
      </CardHeader>
      {displayLimitWindows(pool).map((row) => (
        <PoolWindowCard
          key={`${row.kind}:${row.id}`}
          theme={theme}
          compact={compact}
          pool={row}
          color={color}
          now={now}
        />
      ))}
    </View>
  );
}

function BalanceCard({
  theme,
  balance,
  handle,
}: {
  readonly theme: PluginTheme;
  readonly balance: LimitBalance;
  readonly handle: ReactNode;
}) {
  return (
    <View style={{ gap: 12 }}>
      <CardHeader theme={theme} driver={balance.driver} handle={handle}>
        <SensitiveText text={balance.displayName} />
      </CardHeader>
      <View
        style={{
          flexDirection: "row",
          flexWrap: "wrap",
          columnGap: 32,
          rowGap: 12,
          padding: 16,
          borderRadius: 8,
          borderWidth: 1,
          borderColor: theme.colors.border,
        }}
      >
        {balance.details.map((detail) => (
          <View key={detail.id} style={{ gap: 4 }}>
            <Text style={{ color: theme.colors.foregroundMuted, fontSize: 14, lineHeight: 20 }}>
              {detail.label}
            </Text>
            <Text
              style={{
                color:
                  detail.tone === "danger" ? theme.colors.statusDanger : theme.colors.foreground,
                fontSize: 30,
                lineHeight: 36,
                fontWeight: "600",
                fontVariant: TABULAR,
              }}
            >
              {detail.value}
            </Text>
          </View>
        ))}
      </View>
    </View>
  );
}

function LimitNotices({
  theme,
  notices,
}: {
  readonly theme: PluginTheme;
  readonly notices: readonly string[];
}) {
  if (notices.length === 0) return null;
  return (
    <View
      accessibilityRole="alert"
      style={{
        flexDirection: "row",
        gap: 8,
        padding: 12,
        borderRadius: 8,
        borderWidth: 1,
        borderColor: theme.colors.statusWarning,
      }}
    >
      <Icon name="TriangleAlert" size={16} color={theme.colors.statusWarning} />
      <View style={{ flex: 1, gap: 2 }}>
        {notices.map((notice) => (
          <Text
            key={notice}
            style={{
              color: theme.colors.foreground,
              fontSize: 14,
              lineHeight: 20,
              fontWeight: "500",
            }}
          >
            <SensitiveText text={notice} />
          </Text>
        ))}
      </View>
    </View>
  );
}

const SECTION_GAP = 32;

/** One draggable card: a provider's pooled limits, or one login's balance. */
type LimitCard =
  | { readonly kind: "pool"; readonly key: string; readonly pool: LimitPool }
  | { readonly kind: "balance"; readonly key: string; readonly balance: LimitBalance };

// Keys outlive a session in the saved order, so they name the provider or login, not a position.
function limitCards(pools: readonly LimitPool[], balances: readonly LimitBalance[]): LimitCard[] {
  return [
    ...pools.map((pool) => ({ kind: "pool" as const, key: `pool:${pool.driver}`, pool })),
    ...balances.map((balance) => ({
      kind: "balance" as const,
      key: `balance:${balance.displayName}`,
      balance,
    })),
  ];
}

const cardLabel = (card: LimitCard) =>
  card.kind === "pool" ? card.pool.label : card.balance.displayName;

export function LimitsView({
  theme,
  compact,
  providers,
  credits,
  visible,
  now,
  onRedeemed,
}: {
  readonly theme: PluginTheme;
  readonly compact: boolean;
  readonly providers: readonly ProviderUsage[];
  readonly credits: ResetCreditList | undefined;
  readonly visible: ReadonlySet<UsageProvider>;
  readonly now: number;
  readonly onRedeemed: () => void;
}) {
  const { pools, balances, notices, empty } = useMemo(
    () => limitsModel(providers, visible, now, credits),
    [providers, visible, now, credits],
  );
  const cards = useMemo(() => limitCards(pools, balances), [pools, balances]);
  const renderCard = useCallback(
    (card: LimitCard, handle: ReactNode) =>
      card.kind === "pool" ? (
        <PoolSection theme={theme} compact={compact} pool={card.pool} now={now} handle={handle} />
      ) : (
        <BalanceCard theme={theme} balance={card.balance} handle={handle} />
      ),
    [theme, compact, now],
  );
  return (
    <SegmentPopoverRoot theme={theme} now={now} onRedeemed={onRedeemed}>
      <View style={{ gap: SECTION_GAP }}>
        {empty ? (
          <Text style={textStyles(theme).muted}>No provider reports subscription limits.</Text>
        ) : null}
        <ArrangedCards
          theme={theme}
          compact={compact}
          cards={cards}
          gap={SECTION_GAP}
          label={cardLabel}
          renderCard={renderCard}
        />
        <LimitNotices theme={theme} notices={notices} />
      </View>
    </SegmentPopoverRoot>
  );
}
