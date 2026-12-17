// Ported from T3 Code (MIT, Copyright (c) 2026 T3 Tools Inc.):
// apps/web/src/components/usage/UsageLimitsPooled.tsx and UsageLimits.tsx (pooled limit cards).
import type { PluginTheme } from "@getpaseo/plugin";
import { Icon } from "@getpaseo/plugin/client/ui";
import { createContext, use, useCallback, useMemo, useState, type ReactNode } from "react";
import { Text, View, type LayoutChangeEvent } from "react-native";
import type { ClaudeLoginLimits } from "../shared/claudeLimits.js";
import type { UsageProvider } from "../shared/usage.js";
import { ArrangedCards } from "./ArrangedCards.js";
import type { ExternalQuotaSource } from "./externalUsage.js";
import type { LimitBalance, LimitProblem, ProviderUsage } from "./limitAccounts.js";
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
import { TABULAR, TEXT, WEIGHT } from "./scale.js";
import { textStyles } from "./ui.js";

const PACE: Record<LimitPace, { readonly icon: string; readonly label: string }> = {
  ahead: { icon: "TrendingUp", label: "Ahead of pace: spending faster than the window elapses" },
  on: { icon: "Gauge", label: "On pace with the window" },
  under: { icon: "TrendingDown", label: "Under pace: headroom left for the rest of the window" },
};

const SEGMENT_RADIUS = 6;
const FILL_OPACITY = 0.35;
const HATCH_OPACITY = 0.2;
const ShowUsedContext = createContext(false);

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
  left,
}: {
  color: string;
  width: number;
  height: number;
  percent: number;
  left?: number;
}) {
  const side = hatchCanvasSide((percent / 100) * width, height);
  return (
    <View
      style={{
        position: "absolute",
        ...(left === undefined ? { right: 0 } : { left: `${left}%` }),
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
  const showUsed = use(ShowUsedContext);
  const fillPercent = showUsed ? 100 - remaining : remaining;
  const hatchWidth = showUsed ? Math.min(hatchPercent, fillPercent) : hatchPercent;
  const hatchLeft =
    showUsed && hatchWidth > 0 ? Math.max(0, fillPercent - hatchWidth) : undefined;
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
          width: `${fillPercent}%`,
          borderRadius: SEGMENT_RADIUS,
          backgroundColor: color,
          opacity: FILL_OPACITY,
        }}
      />
      {hatchWidth > 0 ? (
        <Hatch
          color={color}
          width={width}
          height={height}
          percent={hatchWidth}
          left={hatchLeft}
        />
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
      <Text style={{ color, ...TEXT["2xs"], fontWeight: WEIGHT.semibold, fontVariant: TABULAR }}>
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
  const text = { ...TEXT["2xs"], fontVariant: TABULAR } as const;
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
  const showUsed = use(ShowUsedContext);
  const remaining = remainingPercent(member.window);
  const strong = { color: theme.colors.foreground, ...TEXT.xs } as const;
  return (
    <>
      <Text numberOfLines={1} style={[strong, { fontWeight: WEIGHT.medium, flexShrink: 1 }]}>
        <SensitiveText text={member.account.displayName} />
      </Text>
      <Text style={[strong, { fontWeight: WEIGHT.semibold, fontVariant: TABULAR }]}>
        {showUsed ? 100 - remaining : remaining}%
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
        ...TEXT["3xs"],
        fontWeight: WEIGHT.semibold,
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
  const showUsed = use(ShowUsedContext);
  const [width, onLayout] = useWidth();
  const remaining = remainingPercent(member.window);
  const pace = paceRemainingPercent(member.window, now);
  const mark = paceMark(pace === null ? null : showUsed ? 100 - pace : pace, width);
  const hatchPercent = hatchWidthPercent(
    remaining,
    member.refillPercent,
    payload.reset !== undefined,
  );
  return (
    <SegmentTrigger
      payload={payload}
      label={segmentLabel(member, now, showUsed)}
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
  const showUsed = use(ShowUsedContext);
  const refillIn = formatResetsIn(member.window, now, "refill");
  return (
    <SegmentTrigger
      payload={payload}
      label={segmentLabel(member, now, showUsed)}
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
        ...TEXT.xs,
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
  const showUsed = use(ShowUsedContext);
  const layout = cardLayout(compact);
  const shownPercent = showUsed ? 100 - pool.remainingPercent : pool.remainingPercent;
  return (
    <View
      style={[
        innerCard(theme),
        {
          flexDirection: layout.flexDirection,
          alignItems: layout.alignItems,
          columnGap: 24,
          rowGap: 12,
        },
      ]}
    >
      <View style={{ width: layout.figuresWidth, gap: 4 }}>
        <Text
          style={{
            color: theme.colors.foreground,
            ...TEXT.sm,
            fontWeight: WEIGHT.medium,
          }}
        >
          {pool.label}
        </Text>
        <View style={{ flexDirection: "row", alignItems: "baseline", gap: 8 }}>
          <Text
            style={{
              color: theme.colors.foreground,
              ...TEXT["3xl"],
              fontWeight: WEIGHT.semibold,
              fontVariant: TABULAR,
            }}
          >
            {shownPercent}%
          </Text>
          <Text style={{ color: theme.colors.foregroundMuted, ...TEXT.sm }}>
            {showUsed ? "used" : "left"}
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

const CARD_PADDING = 16;

/** A rounded, bordered box with the given background. */
function box(theme: PluginTheme, background: string, radius: number) {
  return {
    borderRadius: radius,
    borderWidth: 1,
    borderColor: theme.colors.border,
    backgroundColor: background,
  } as const;
}

/** What a card's drag moves: Paseo's Usage card surface, which follows the theme. */
function CardFrame({
  theme,
  children,
}: {
  readonly theme: PluginTheme;
  readonly children: ReactNode;
}) {
  return (
    <View style={[box(theme, theme.colors.surface1, 12), { padding: CARD_PADDING, gap: 12 }]}>
      {children}
    </View>
  );
}

/** A T3 card inside the frame: one limit window, a login's balances, or a read problem. */
function innerCard(theme: PluginTheme) {
  return { ...box(theme, theme.colors.surface0, 8), padding: 16 } as const;
}

const STATUS_LABEL: Partial<Record<LimitProblem["status"], string>> = {
  error: "Error",
  unavailable: "Unavailable",
};

/** The status dot and word Paseo's Usage card shows on a report it could not read. */
function ReadStatus(props: {
  readonly theme: PluginTheme;
  readonly status: LimitProblem["status"];
}) {
  const { theme, status } = props;
  const label = STATUS_LABEL[status];
  if (!label) return null;
  const dot = status === "error" ? theme.colors.statusDanger : theme.colors.foregroundMuted;
  return (
    <View style={{ marginLeft: "auto", flexDirection: "row", alignItems: "center", gap: 6 }}>
      <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: dot }} />
      <Text style={{ color: theme.colors.foregroundMuted, ...TEXT.xs }}>
        {label}
      </Text>
    </View>
  );
}

/**
 * The provider's mark and name at the top of its card. The row reaches into the card's left
 * padding, where the drag handle sits: Android delivers no touches where a child overflows its
 * parent.
 */
function CardHeader(props: {
  readonly theme: PluginTheme;
  readonly driver: string;
  readonly handle: ReactNode;
  readonly status?: LimitProblem["status"];
  readonly children: ReactNode;
}) {
  const { theme, driver, handle, status, children } = props;
  return (
    <View
      accessibilityRole="header"
      style={{
        position: "relative",
        flexDirection: "row",
        alignItems: "center",
        gap: 8,
        marginLeft: -CARD_PADDING,
        paddingLeft: CARD_PADDING,
        marginVertical: -8,
        paddingVertical: 8,
      }}
    >
      {handle}
      <View style={{ width: 20, height: 20, alignItems: "center", justifyContent: "center" }}>
        <ProviderMark provider={knownProvider(driver)} size={16} theme={theme} />
      </View>
      <Text
        style={{
          flexShrink: 1,
          color: theme.colors.foreground,
          ...TEXT.sm,
          fontWeight: WEIGHT.medium,
        }}
      >
        {children}
      </Text>
      {status ? <ReadStatus theme={theme} status={status} /> : null}
    </View>
  );
}

/** Paseo's warning alert: amber border, icon and text. */
function WarningBox({
  theme,
  messages,
}: {
  readonly theme: PluginTheme;
  readonly messages: readonly string[];
}) {
  const amber = theme.colors.statusWarning;
  return (
    <View
      accessibilityRole="alert"
      style={{
        flexDirection: "row",
        gap: 8,
        padding: 12,
        borderRadius: 8,
        borderWidth: 1,
        borderColor: amber,
      }}
    >
      <Icon name="TriangleAlert" size={16} color={amber} />
      <View style={{ flex: 1, gap: 2 }}>
        {messages.map((message, index) => (
          <Text key={`${index}:${message}`} style={{ color: amber, ...TEXT.sm }}>
            <SensitiveText text={message} />
          </Text>
        ))}
      </View>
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
    <CardFrame theme={theme}>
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
    </CardFrame>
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
    <CardFrame theme={theme}>
      <CardHeader theme={theme} driver={balance.driver} handle={handle}>
        <SensitiveText text={balance.displayName} />
      </CardHeader>
      <View
        style={[
          innerCard(theme),
          { flexDirection: "row", flexWrap: "wrap", columnGap: 32, rowGap: 12 },
        ]}
      >
        {balance.details.map((detail) => (
          <View key={detail.id} style={{ gap: 4 }}>
            <Text style={{ color: theme.colors.foregroundMuted, ...TEXT.sm }}>
              {detail.label}
            </Text>
            <Text
              style={{
                color:
                  detail.tone === "danger" ? theme.colors.statusDanger : theme.colors.foreground,
                ...TEXT["3xl"],
                fontWeight: WEIGHT.semibold,
                fontVariant: TABULAR,
              }}
            >
              {detail.value}
            </Text>
          </View>
        ))}
      </View>
    </CardFrame>
  );
}

function ProblemCard({
  theme,
  problem,
  handle,
}: {
  readonly theme: PluginTheme;
  readonly problem: LimitProblem;
  readonly handle: ReactNode;
}) {
  return (
    <CardFrame theme={theme}>
      <CardHeader theme={theme} driver={problem.driver} handle={handle} status={problem.status}>
        <SensitiveText text={problem.displayName} />
      </CardHeader>
      <WarningBox theme={theme} messages={[problem.message]} />
    </CardFrame>
  );
}

/** T3's HTTP quota source card: each account's named windows, without pooling bars. */
function QuotaSourceCard({
  theme,
  source,
  now,
}: {
  readonly theme: PluginTheme;
  readonly source: ExternalQuotaSource;
  readonly now: number;
}) {
  const showUsed = use(ShowUsedContext);
  return (
    <CardFrame theme={theme}>
      <CardHeader
        theme={theme}
        driver="http"
        handle={null}
      >
        {source.label}
      </CardHeader>
      {source.accounts.map((account) => (
        <View key={account.id} style={[innerCard(theme), { gap: 6 }]}>
          <Text
            style={{
              color: theme.colors.foreground,
              ...TEXT.sm,
              fontWeight: WEIGHT.medium,
            }}
          >
            {account.label}
          </Text>
          {account.windows.map((window) => {
            const remaining = Math.max(0, Math.min(100, Math.round(100 - window.usedPercent)));
            const reset = formatResetsIn(window, now);
            return (
              <View
                key={window.id}
                style={{ flexDirection: "row", justifyContent: "space-between", gap: 12 }}
              >
                <Text style={{ color: theme.colors.foregroundMuted, ...TEXT.sm }}>
                  {window.label}
                </Text>
                <Text
                  style={{
                    color: theme.colors.foregroundMuted,
                    ...TEXT.sm,
                    fontVariant: TABULAR,
                  }}
                >
                  {showUsed ? 100 - remaining : remaining}% {showUsed ? "used" : "left"}
                  {reset ? ` · ${reset}` : ""}
                </Text>
              </View>
            );
          })}
        </View>
      ))}
    </CardFrame>
  );
}

const CARD_GAP = 16;

/** One draggable card: a provider's pooled limits, one login's balance, or a login it could not read. */
type LimitCard =
  | { readonly kind: "pool"; readonly key: string; readonly pool: LimitPool }
  | { readonly kind: "balance"; readonly key: string; readonly balance: LimitBalance }
  | { readonly kind: "problem"; readonly key: string; readonly problem: LimitProblem };

// Keys outlive a session in the saved order, so they name the provider or login, not a position.
function limitCards(
  pools: readonly LimitPool[],
  balances: readonly LimitBalance[],
  problems: readonly LimitProblem[],
): LimitCard[] {
  return [
    ...pools.map((pool) => ({ kind: "pool" as const, key: `pool:${pool.driver}`, pool })),
    ...balances.map((balance) => ({
      kind: "balance" as const,
      key: `balance:${balance.displayName}`,
      balance,
    })),
    ...problems.map((problem) => ({
      kind: "problem" as const,
      key: `problem:${problem.displayName}`,
      problem,
    })),
  ];
}

function cardLabel(card: LimitCard): string {
  if (card.kind === "pool") return card.pool.label;
  return card.kind === "balance" ? card.balance.displayName : card.problem.displayName;
}

export function LimitsView({
  theme,
  compact,
  providers,
  credits,
  logins,
  visible,
  now,
  notices: extraNotices = [],
  quotaSources = [],
  showUsed = false,
  onRedeemed,
}: {
  readonly theme: PluginTheme;
  readonly compact: boolean;
  readonly providers: readonly ProviderUsage[];
  readonly credits: ResetCreditList | undefined;
  readonly logins: readonly ClaudeLoginLimits[] | undefined;
  readonly visible: ReadonlySet<UsageProvider>;
  readonly now: number;
  readonly notices?: readonly string[];
  readonly quotaSources?: readonly ExternalQuotaSource[];
  readonly showUsed?: boolean;
  readonly onRedeemed: () => void;
}) {
  const model = useMemo(
    () => limitsModel(providers, visible, now, credits, logins),
    [providers, visible, now, credits, logins],
  );
  const { pools, balances, problems } = model;
  const notices = [...model.notices, ...extraNotices];
  const empty = model.empty && notices.length === 0;
  const cards = useMemo(() => limitCards(pools, balances, problems), [pools, balances, problems]);
  const renderCard = useCallback(
    (card: LimitCard, handle: ReactNode) => {
      if (card.kind === "pool")
        return (
          <PoolSection theme={theme} compact={compact} pool={card.pool} now={now} handle={handle} />
        );
      if (card.kind === "balance")
        return <BalanceCard theme={theme} balance={card.balance} handle={handle} />;
      return <ProblemCard theme={theme} problem={card.problem} handle={handle} />;
    },
    [theme, compact, now],
  );
  return (
    <ShowUsedContext value={showUsed}>
      <SegmentPopoverRoot theme={theme} now={now} showUsed={showUsed} onRedeemed={onRedeemed}>
        <View style={{ gap: CARD_GAP }}>
        {empty ? (
          <Text style={textStyles(theme).muted}>No provider reports subscription limits.</Text>
        ) : null}
        <ArrangedCards
          theme={theme}
          compact={compact}
          cards={cards}
          gap={CARD_GAP}
          label={cardLabel}
          renderCard={renderCard}
        />
        {quotaSources.map((source) => (
          <QuotaSourceCard key={source.id} theme={theme} source={source} now={now} />
        ))}
        {notices.length > 0 ? <WarningBox theme={theme} messages={notices} /> : null}
        </View>
      </SegmentPopoverRoot>
    </ShowUsedContext>
  );
}
