// Ported from T3 Code (MIT, Copyright (c) 2026 T3 Tools Inc.):
// apps/web/src/components/usage/UsageLimitsPooled.tsx and UsageLimits.tsx (pooled limit cards).
import type { PluginTheme } from "@getpaseo/plugin";
import { Icon } from "@getpaseo/plugin/client/ui";
import { memo, useCallback, useMemo, useState, type ReactNode } from "react";
import { ActivityIndicator, Platform, Pressable, Text, View } from "react-native";
import type { AntigravityLoginLimits } from "../shared/contracts/antigravityLimits.js";
import type { ClaudeLoginLimits } from "../shared/claudeLimits.js";
import type { QuotaHistoryOutput, QuotaWindowSeries } from "../shared/quotaHistory.js";
import type { QuotaProvider } from "../shared/contracts/quota.js";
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
  hatchWidthPercent,
  paceMark,
  type PaceMark,
} from "./limitBar.js";
import { HatchFill } from "./SvgIconLeaf.js";
import {
  displayLimitWindows,
  limitDisplayPercent,
  memberCycleBounds,
  paceDisplayPercent,
  remainingPercent,
  type LimitBalanceEntry,
  type LimitDisplayMode,
  type LimitPace,
  type LimitPool,
  type LimitPoolMember,
  type LimitPoolWindow,
} from "./limits.js";
import { SensitiveText } from "./RedactedText.js";
import {
  SegmentPopoverRoot,
  SegmentTrigger,
  type AccountRefresh,
  type SegmentPayload,
} from "./SegmentPopover.js";
import { glassStyle, withAlpha } from "./glass.js";
import { formatBalanceSummary, formatDuration, formatResetsIn } from "./limitsCopy.js";
import { knownProvider, ProviderMark, providerColors } from "./providers.js";
import { GAP, ICON, RADIUS, roles, space, TABULAR, TEXT, WEIGHT } from "./scale.js";
import { formatShortTime } from "./format.js";
import { Segmented, textStyles, useMeasuredWidth } from "./ui.js";
import { WindowHistoryChart } from "./WindowHistoryChart.js";
import {
  historyDaysForRange,
  isShortLimitWindow,
  type QuotaHistoryDays,
  type WindowHistoryRange,
  type WindowViewMode,
} from "./windowHistory.js";

export interface QuotaHistorySlice {
  readonly data?: QuotaHistoryOutput;
  readonly loading: boolean;
  readonly error?: unknown;
}

export type QuotaHistoryByDays = Partial<Record<QuotaHistoryDays, QuotaHistorySlice>>;

const WINDOW_VIEW_OPTIONS = [
  { value: "now", label: "Progress" },
  { value: "line", label: "Line" },
  { value: "bar", label: "Bar" },
] as const;

const EMPTY_SERIES: readonly QuotaWindowSeries[] = [];

const PACE: Record<
  LimitPace,
  { readonly icon: string; readonly title: string; readonly detail: string }
> = {
  ahead: {
    icon: "TrendingUp",
    title: "Ahead of pace",
    detail: "Spending faster than the window elapses",
  },
  on: {
    icon: "Gauge",
    title: "On pace",
    detail: "Spending in line with the window",
  },
  under: {
    icon: "TrendingDown",
    title: "Under pace",
    detail: "Headroom left for the rest of the window",
  },
};

const SEGMENT_RADIUS = RADIUS.md;
const FILL_OPACITY = 0.35;
const HATCH_OPACITY = 0.2;

function formatRunsOut(ms: number): string {
  return ms < 60_000 ? "< 1m" : formatDuration(ms);
}

const PaceIcon = memo(function PaceIcon({
  theme,
  pace,
  runsOutLabel,
  onOpenChange,
}: {
  readonly theme: PluginTheme;
  readonly pace: LimitPace | null;
  readonly runsOutLabel: string | null;
  readonly onOpenChange?: (open: boolean) => void;
}) {
  const role = roles(theme);
  const [hovered, setHovered] = useState(false);
  const [pinned, setPinned] = useState(false);
  if (!pace) return <View aria-hidden style={{ width: 20, height: 20 }} />;
  const meta = PACE[pace];
  const open = hovered || pinned;
  const setHoverState = (next: boolean) => {
    setHovered(next);
    onOpenChange?.(next || pinned);
  };
  const togglePin = () => {
    const next = !pinned;
    setPinned(next);
    onOpenChange?.(hovered || next);
  };
  const detail =
    runsOutLabel !== null ? `At this pace, runs out in ${runsOutLabel}` : meta.detail;
  return (
    <View style={{ position: "relative", zIndex: open ? 40 : undefined }}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${meta.title}: ${detail}`}
        hitSlop={4}
        onHoverIn={() => setHoverState(true)}
        onHoverOut={() => setHoverState(false)}
        onPress={togglePin}
        style={{
          width: 20,
          height: 20,
          borderRadius: RADIUS.sm,
          alignItems: "center",
          justifyContent: "center",
          backgroundColor: open ? withAlpha(role.foreground, 0.08) : "transparent",
          cursor: "pointer",
        }}
      >
        <Icon
          name={meta.icon}
          size={ICON["3.5"]}
          color={open ? role.foreground : role.muted}
        />
      </Pressable>
      {open ? (
        <View
          pointerEvents="none"
          accessibilityRole="summary"
          style={{
            position: "absolute",
            bottom: 24,
            left: -4,
            zIndex: 50,
            minWidth: 180,
            maxWidth: 240,
            paddingHorizontal: space(2),
            paddingVertical: space(2),
            borderRadius: RADIUS.md,
            borderWidth: 1,
            borderColor: withAlpha(role.border, 0.7),
            ...glassStyle(role.background, Platform.OS === "web"),
            shadowColor: "#000",
            shadowOpacity: 0.12,
            shadowRadius: 12,
            shadowOffset: { width: 0, height: 6 },
            gap: GAP.inline,
          }}
        >
          <Text
            style={{
              color: role.foreground,
              ...TEXT.xs,
              fontWeight: WEIGHT.semibold,
            }}
          >
            {meta.title}
          </Text>
          <Text style={{ color: role.muted, ...TEXT["2xs"] }}>{detail}</Text>
        </View>
      ) : null}
    </View>
  );
});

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
  return (
    <View
      style={{
        position: "absolute",
        right: 0,
        top: 0,
        bottom: 0,
        width: `${percent}%`,
        overflow: "hidden",
      }}
    >
      <HatchFill
        color={color}
        width={(percent / 100) * width}
        height={height}
        opacity={HATCH_OPACITY}
      />
    </View>
  );
}

/** Track, fill and hatch, laid out over the full segment width. */
const SegmentLayers = memo(function SegmentLayers(props: {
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
        backgroundColor: roles(theme).track,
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
});

/** Cuts a 6px card-surface slot around the pace tick without mounting the bar layers twice. */
function Gapped({
  mark,
  width,
  gapColor,
  children,
}: {
  mark: PaceMark | null;
  width: number;
  gapColor: string;
  children: ReactNode;
}) {
  return (
    <View style={{ position: "absolute", left: 0, top: 0, bottom: 0, width }}>
      {children}
      {mark ? (
        <View
          pointerEvents="none"
          style={{
            position: "absolute",
            left: mark.gapStart,
            top: 0,
            bottom: 0,
            width: Math.max(0, mark.gapEnd - mark.gapStart),
            backgroundColor: gapColor,
          }}
        />
      ) : null}
    </View>
  );
}

/** "🎫 2": banked reset credits, as T3's ticket. */
const Tickets = memo(function Tickets({
  theme,
  count,
  color,
}: {
  readonly theme: PluginTheme;
  readonly count: number;
  readonly color: string;
}) {
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: GAP.inline }}>
      <Icon name="Ticket" size={ICON["3"]} color={color} />
      <Text style={{ color, ...TEXT["2xs"], fontWeight: WEIGHT.semibold, fontVariant: TABULAR }}>
        {count}
      </Text>
    </View>
  );
});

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
        <Text numberOfLines={1} style={[text, { color }]}>
          {refillIn}
        </Text>
      ) : null}
      {refillIn && credits ? <Text style={[text, { color: dotColor }]}>·</Text> : null}
      {credits ? <Tickets theme={theme} count={credits} color={roles(theme).foreground} /> : null}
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
  const role = roles(theme);
  return (
    <View
      testID="limit-reset-chip"
      style={{
        marginLeft: "auto",
        flexShrink: 0,
        flexDirection: "row",
        alignItems: "center",
        gap: GAP.inline,
        borderRadius: RADIUS.sm,
        backgroundColor: role.background,
        paddingHorizontal: space(2),
        paddingVertical: space(1),
      }}
    >
      <RefillAndTickets
        theme={theme}
        refillIn={refillIn}
        credits={credits}
        color={role.foreground}
        dotColor={role.muted}
      />
    </View>
  );
}

/** The account's name and its remaining share, as segments and legend rows show them. */
function AccountShare({
  theme,
  member,
  displayMode,
}: {
  readonly theme: PluginTheme;
  readonly member: LimitPoolMember;
  readonly displayMode: LimitDisplayMode;
}) {
  const strong = { color: roles(theme).foreground, ...TEXT.xs } as const;
  return (
    <>
      <Text
        numberOfLines={1}
        style={[strong, { fontWeight: WEIGHT.medium, flexShrink: 1, minWidth: 0 }]}
      >
        <SensitiveText text={member.account.displayName} />
      </Text>
      <Text
        style={[strong, { fontWeight: WEIGHT.semibold, fontVariant: TABULAR, flexShrink: 0 }]}
      >
        {limitDisplayPercent(remainingPercent(member.window), displayMode)}%
      </Text>
    </>
  );
}

function SegmentNumber({ theme, index }: { readonly theme: PluginTheme; readonly index: number }) {
  return (
    <Text
      style={{
        color: roles(theme).foreground,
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
        backgroundColor: roles(theme).foreground,
      }}
    />
  );
}

function SegmentContent(props: {
  readonly theme: PluginTheme;
  readonly member: LimitPoolMember;
  readonly now: number;
  readonly showAccountName: boolean;
  readonly displayMode: LimitDisplayMode;
}) {
  const { theme, member, now, showAccountName, displayMode } = props;
  const refillIn = formatResetsIn(member.window, now, "refill");
  const credits = creditCount(member);
  return (
    <View
      style={{
        flex: 1,
        flexDirection: "row",
        alignItems: "center",
        gap: GAP.inline,
        paddingHorizontal: space(2),
        overflow: "hidden",
      }}
    >
      {showAccountName ? (
        <AccountShare theme={theme} member={member} displayMode={displayMode} />
      ) : null}
      {refillIn || credits ? (
        <ResetChip theme={theme} refillIn={refillIn} credits={credits} />
      ) : null}
    </View>
  );
}

const PoolSegment = memo(function PoolSegment(props: {
  readonly theme: PluginTheme;
  readonly payload: SegmentPayload;
  readonly color: string;
  readonly now: number;
  readonly index: number;
  readonly columnCount: number;
  readonly roomy: boolean;
  readonly height: number;
  readonly showAccountName: boolean;
  readonly displayMode: LimitDisplayMode;
}) {
  const { theme, payload, color, now, roomy, height, columnCount, displayMode } = props;
  const role = roles(theme);
  const { member } = payload;
  const [width, onLayout] = useMeasuredWidth(`limit-pool-segment:${columnCount}`);
  const remaining = remainingPercent(member.window);
  const fillPercent = limitDisplayPercent(remaining, displayMode);
  const mark = paceMark(paceDisplayPercent(member.window, now, displayMode), width);
  const hatchPercent =
    displayMode === "remaining"
      ? hatchWidthPercent(remaining, member.refillPercent, payload.reset !== undefined)
      : 0;
  return (
    <SegmentTrigger
      payload={payload}
      label={segmentLabel(member, now, displayMode)}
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
        outlineColor: role.border,
        outlineOffset: -1,
      }}
    >
      <View
        onLayout={onLayout}
        style={{ position: "absolute", left: 0, right: 0, top: 0, bottom: 0 }}
      />
      {width > 0 ? (
        <Gapped mark={mark} width={width} gapColor={role.background}>
          <SegmentLayers
            theme={theme}
            color={color}
            width={width}
            height={height}
            remaining={fillPercent}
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
          displayMode={displayMode}
        />
      ) : (
        <View style={{ flex: 1, alignItems: "center", justifyContent: "center" }}>
          <SegmentNumber theme={theme} index={props.index} />
        </View>
      )}
    </SegmentTrigger>
  );
});

/** Below the bar on narrow pools, one static line per segment number (non-interactive). */
const LegendRow = memo(function LegendRow(props: {
  readonly theme: PluginTheme;
  readonly member: LimitPoolMember;
  readonly color: string;
  readonly now: number;
  readonly index: number;
  readonly displayMode: LimitDisplayMode;
}) {
  const { theme, member, color, now, index, displayMode } = props;
  const role = roles(theme);
  const refillIn = formatResetsIn(member.window, now, "refill");
  return (
    <View
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: GAP.inline,
        paddingHorizontal: space(2),
        paddingVertical: space(1),
        borderRadius: RADIUS.md,
      }}
    >
      <View
        style={{
          width: 16,
          height: 16,
          borderRadius: RADIUS.sm,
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
            borderRadius: RADIUS.sm,
            backgroundColor: color,
            opacity: FILL_OPACITY,
          }}
        />
        <SegmentNumber theme={theme} index={index} />
      </View>
      <AccountShare theme={theme} member={member} displayMode={displayMode} />
      <View
        style={{
          marginLeft: "auto",
          flexShrink: 0,
          flexDirection: "row",
          alignItems: "center",
          gap: GAP.inline,
        }}
      >
        <RefillAndTickets
          theme={theme}
          refillIn={refillIn}
          credits={creditCount(member)}
          color={role.muted}
          dotColor={role.muted}
        />
      </View>
    </View>
  );
});

const PoolBar = memo(function PoolBar({
  theme,
  pool,
  color,
  now,
  displayMode,
}: {
  theme: PluginTheme;
  pool: LimitPoolWindow;
  color: string;
  now: number;
  displayMode: LimitDisplayMode;
}) {
  const [width, onLayout] = useMeasuredWidth(`limit-pool-bar:${pool.columns.length}`);
  const layout = useMemo(() => poolBarLayout(pool, width), [pool, width]);
  const payloads = useMemo(() => {
    const resetByKey = new Map(
      pool.resets.map((reset) => [reset.member.account.key, reset] as const),
    );
    const map = new Map<string, SegmentPayload>();
    for (const column of pool.columns) {
      if (!column.window) continue;
      map.set(column.account.key, {
        member: column,
        reset: resetByKey.get(column.account.key),
      });
    }
    return map;
  }, [pool]);
  return (
    <View onLayout={onLayout} style={{ minWidth: 0, gap: GAP.inline }}>
      <View style={{ gap: GAP.inline }}>
        {layout.rows.map((slots, rowIndex) => (
          <View key={rowIndex} style={{ flexDirection: "row", gap: GAP.inline }}>
            {slots.map((slot) => {
              const payload = slot.column.window ? payloads.get(slot.column.account.key) : undefined;
              return payload ? (
                <PoolSegment
                  key={slot.column.account.key}
                  theme={theme}
                  payload={payload}
                  color={color}
                  now={now}
                  index={slot.position + 1}
                  columnCount={layout.columnsPerRow}
                  roomy={layout.roomy}
                  height={layout.height}
                  showAccountName={layout.showAccountName}
                  displayMode={displayMode}
                />
              ) : (
                <View key={slot.column.account.key} style={{ flex: 1, minWidth: 0 }} />
              );
            })}
          </View>
        ))}
      </View>
      {layout.legend.map(({ member, index }) => (
        <LegendRow
          key={member.account.key}
          theme={theme}
          member={member}
          color={color}
          now={now}
          index={index}
          displayMode={displayMode}
        />
      ))}
    </View>
  );
});

function RefillLine({
  theme,
  pool,
  now,
}: {
  theme: PluginTheme;
  pool: LimitPoolWindow;
  now: number;
}) {
  const role = roles(theme);
  const next = nextRefill(pool, now);
  return (
    <View style={{ minHeight: TEXT.xs.lineHeight, justifyContent: "center" }}>
      {next ? (
        <Text
          numberOfLines={1}
          style={{
            color: role.muted,
            ...TEXT.xs,
            fontVariant: TABULAR,
          }}
        >
          <Text style={{ color: role.foreground, fontWeight: WEIGHT.medium }}>
            ↻ +{next.restoresPercent}%
          </Text>{" "}
          in {formatDuration(next.at - now)}
        </Text>
      ) : null}
    </View>
  );
}

const PoolWindowCard = memo(function PoolWindowCard(props: {
  readonly theme: PluginTheme;
  readonly compact: boolean;
  readonly parentPool: LimitPool;
  readonly pool: LimitPoolWindow;
  readonly color: string;
  readonly now: number;
  readonly displayMode: LimitDisplayMode;
  readonly quotaHistoryByDays?: QuotaHistoryByDays;
  readonly onRequestHistoryDays?: (days: QuotaHistoryDays) => void;
  readonly onPrefetchHistoryDays?: (days: QuotaHistoryDays) => void;
}) {
  const {
    theme,
    compact,
    parentPool,
    pool,
    color,
    now,
    displayMode,
    quotaHistoryByDays,
    onRequestHistoryDays,
    onPrefetchHistoryDays,
  } = props;
  const role = roles(theme);
  const [paceOpen, setPaceOpen] = useState(false);
  const [viewMode, setViewMode] = useState<WindowViewMode>("now");
  const hasActiveCycle = useMemo(
    () => pool.members.some((member) => memberCycleBounds(member.window, now) !== null),
    [pool.members, now],
  );
  const [historyRange, setHistoryRange] = useState<WindowHistoryRange>(() =>
    hasActiveCycle ? "cycle" : 7,
  );
  const effectiveRange: WindowHistoryRange =
    historyRange === "cycle" && !hasActiveCycle ? 7 : historyRange;
  const layout = cardLayout(compact);
  const historyEnabled =
    !isShortLimitWindow(pool) && Boolean(onRequestHistoryDays || quotaHistoryByDays);
  const historyDays = historyDaysForRange(effectiveRange);
  const historySlice = quotaHistoryByDays?.[historyDays];

  const handleViewModeChange = useCallback(
    (next: WindowViewMode) => {
      setViewMode(next);
      if (next !== "now") onRequestHistoryDays?.(historyDays);
    },
    [onRequestHistoryDays, historyDays],
  );

  const handleHoverViewMode = useCallback(
    (next: WindowViewMode) => {
      if (next !== "now") onPrefetchHistoryDays?.(historyDays);
    },
    [onPrefetchHistoryDays, historyDays],
  );

  const handleRangeChange = useCallback(
    (next: WindowHistoryRange) => {
      setHistoryRange(next);
      onRequestHistoryDays?.(historyDaysForRange(next));
    },
    [onRequestHistoryDays],
  );

  return (
    <View
      style={[
        innerCard(theme),
        {
          gap: GAP.group,
          zIndex: paceOpen ? 30 : undefined,
        },
      ]}
    >
      <View
        style={{
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
          gap: GAP.related,
        }}
      >
        <Text
          numberOfLines={1}
          style={{
            color: role.foreground,
            ...TEXT.sm,
            fontWeight: WEIGHT.medium,
            flexShrink: 1,
          }}
        >
          {pool.label}
        </Text>
        {historyEnabled ? (
          <Segmented
            theme={theme}
            label={`${pool.label} view`}
            options={WINDOW_VIEW_OPTIONS}
            value={viewMode}
            onChange={handleViewModeChange}
            onHoverOption={onPrefetchHistoryDays ? handleHoverViewMode : undefined}
          />
        ) : null}
      </View>
      <View
        style={{
          flexDirection: layout.flexDirection,
          alignItems: viewMode === "now" ? layout.alignItems : compact ? "stretch" : "flex-start",
          columnGap: GAP.panel,
          rowGap: GAP.group,
        }}
      >
        <View style={{ width: layout.figuresWidth, gap: GAP.inline, zIndex: paceOpen ? 30 : undefined }}>
          <View style={{ flexDirection: "row", alignItems: "baseline", gap: GAP.inline }}>
            <Text
              style={{
                color: role.foreground,
                ...TEXT["3xl"],
                fontWeight: WEIGHT.semibold,
                fontVariant: TABULAR,
              }}
            >
              {displayMode === "used" ? pool.usedPercent : pool.remainingPercent}%
            </Text>
            <View style={{ flexDirection: "row", alignItems: "center", gap: GAP.inline }}>
              <Text style={{ color: role.muted, ...TEXT.sm }}>
                {displayMode === "used" ? "used" : "left"}
              </Text>
              <PaceIcon
                theme={theme}
                pace={pool.pace}
                runsOutLabel={pool.runsOutInMs !== null ? formatRunsOut(pool.runsOutInMs) : null}
                onOpenChange={setPaceOpen}
              />
            </View>
          </View>
          <RefillLine theme={theme} pool={pool} now={now} />
          {pool.runsOutInMs !== null ? (
            <Text
              numberOfLines={1}
              style={{
                color: role.warning,
                ...TEXT.xs,
                fontVariant: TABULAR,
              }}
            >
              {`Runs out in ${formatRunsOut(pool.runsOutInMs)}`}
            </Text>
          ) : null}
        </View>
        <View style={{ flex: layout.barFlex, minWidth: 0 }}>
          {viewMode === "now" ? (
            <PoolBar theme={theme} pool={pool} color={color} now={now} displayMode={displayMode} />
          ) : (
            <WindowHistoryChart
              theme={theme}
              compact={compact}
              pool={parentPool}
              window={pool}
              now={now}
              mode={viewMode}
              displayMode={displayMode}
              range={effectiveRange}
              hasActiveCycle={hasActiveCycle}
              onRangeChange={handleRangeChange}
              series={historySlice?.data?.series ?? EMPTY_SERIES}
              codexAccountCount={historySlice?.data?.codexAccountCount}
              loading={historySlice?.loading ?? false}
              passiveScanPending={!historySlice?.error && Boolean(historySlice?.data?.passiveScanPending)}
              error={historySlice?.error}
            />
          )}
        </View>
      </View>
    </View>
  );
});

const CARD_PADDING = 16;

/** A rounded, bordered box with the given background. */
function box(theme: PluginTheme, background: string, radius: number) {
  return {
    borderRadius: radius,
    borderWidth: 1,
    borderColor: roles(theme).border,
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
    <View style={[box(theme, roles(theme).container, 12), { padding: CARD_PADDING, gap: GAP.group }]}>
      {children}
    </View>
  );
}

/** A T3 card inside the frame: one limit window, a login's balances, or a read problem. */
function innerCard(theme: PluginTheme) {
  return { ...box(theme, roles(theme).background, 8), padding: space(4) } as const;
}

const STATUS_LABEL: Partial<Record<LimitProblem["status"], string>> = {
  error: "Error",
  unavailable: "Unavailable",
  not_fetched: "Not checked",
};

/** The status dot and word Paseo's Usage card shows on a report it could not read. */
function ReadStatus(props: {
  readonly theme: PluginTheme;
  readonly status: LimitProblem["status"];
}) {
  const { theme, status } = props;
  const role = roles(theme);
  const label = STATUS_LABEL[status];
  if (!label) return null;
  const dot = status === "error" ? role.destructive : role.muted;
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: GAP.inline }}>
      <View style={{ width: 8, height: 8, borderRadius: RADIUS.sm, backgroundColor: dot }} />
      <Text style={{ color: role.muted, ...TEXT.xs }}>
        {label}
      </Text>
    </View>
  );
}

/** Refreshes the one account a card shows; nothing for a card `usage.list` cannot name. */
function RefreshAccountButton({
  theme,
  name,
  reportId,
  refresh,
}: {
  readonly theme: PluginTheme;
  readonly name: string;
  readonly reportId: string | undefined;
  readonly refresh: AccountRefresh | undefined;
}) {
  const role = roles(theme);
  if (!refresh || reportId === undefined) return null;
  const pending = refresh.pending === reportId;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`Refresh ${name}`}
      aria-busy={pending}
      disabled={refresh.busy}
      onPress={() => refresh.run(reportId)}
      hitSlop={8}
      style={{
        width: 20,
        height: 20,
        alignItems: "center",
        justifyContent: "center",
        opacity: refresh.busy && !pending ? 0.5 : 1,
      }}
    >
      {pending ? (
        <ActivityIndicator size={ICON["3.5"]} color={role.muted} />
      ) : (
        <Icon name="RefreshCw" size={ICON["3.5"]} color={role.muted} />
      )}
    </Pressable>
  );
}

/** The provider's mark and name at the top of its card. */
function CardHeader(props: {
  readonly theme: PluginTheme;
  readonly driver: string;
  readonly status?: LimitProblem["status"];
  readonly action?: ReactNode;
  readonly children: ReactNode;
}) {
  const { theme, driver, status, action, children } = props;
  return (
    <View
      accessibilityRole="header"
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: GAP.related,
      }}
    >
      <View style={{ width: 20, height: 20, alignItems: "center", justifyContent: "center" }}>
        <ProviderMark provider={knownProvider(driver)} size={ICON["4"]} theme={theme} />
      </View>
      <Text
        style={{
          flexShrink: 1,
          color: roles(theme).foreground,
          ...TEXT.sm,
          fontWeight: WEIGHT.medium,
        }}
      >
        {children}
      </Text>
      <View style={{ marginLeft: "auto", flexDirection: "row", alignItems: "center", gap: GAP.group }}>
        {status ? <ReadStatus theme={theme} status={status} /> : null}
        {action}
      </View>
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
  const amber = roles(theme).warning;
  return (
    <View
      accessibilityRole="alert"
      style={{
        flexDirection: "row",
        gap: GAP.related,
        padding: space(3),
        borderRadius: RADIUS.lg,
        borderWidth: 1,
        borderColor: amber,
      }}
    >
      <Icon name="TriangleAlert" size={ICON["4"]} color={amber} />
      <View style={{ flex: 1, gap: GAP.inline }}>
        {messages.map((message) => (
          <Text key={message} style={{ color: amber, ...TEXT.sm }}>
            <SensitiveText text={message} />
          </Text>
        ))}
      </View>
    </View>
  );
}

function balanceToneColor(theme: PluginTheme, tone: LimitBalanceEntry["tone"], fallback: string) {
  const role = roles(theme);
  if (tone === "danger") return role.destructive;
  if (tone === "warning") return role.warning;
  return fallback;
}

function BalanceEntryRow({
  theme,
  balance,
  accountLabel,
  accentColor,
  now,
}: {
  readonly theme: PluginTheme;
  readonly balance: LimitBalanceEntry;
  readonly accountLabel?: string;
  readonly accentColor: string;
  readonly now: number;
}) {
  const role = roles(theme);
  const summary = formatBalanceSummary(balance);
  const resets = formatResetsIn({ resetsAt: balance.resetsAt ?? undefined }, now);
  const meta = [summary.secondary, resets].filter(Boolean).join(" · ");
  const valueColor = balanceToneColor(theme, balance.tone, role.foreground);
  const barColor = balanceToneColor(theme, balance.tone, accentColor);
  return (
    <View style={{ gap: GAP.inline, minWidth: 0 }}>
      <View
        style={{
          flexDirection: "row",
          flexWrap: "wrap",
          alignItems: "baseline",
          justifyContent: "space-between",
          columnGap: GAP.section,
          rowGap: GAP.inline,
        }}
      >
        <View style={{ flexDirection: "row", alignItems: "center", gap: GAP.inline, flexShrink: 1, minWidth: 0 }}>
          <Text numberOfLines={1} style={{ color: role.muted, ...TEXT.sm, flexShrink: 1 }}>
            {balance.label}
          </Text>
          {accountLabel ? (
            <Text
              numberOfLines={1}
              style={{ color: role.muted, ...TEXT.xs, flexShrink: 1 }}
            >
              · <SensitiveText text={accountLabel} />
            </Text>
          ) : null}
        </View>
        <Text
          style={{
            color: valueColor,
            ...TEXT.sm,
            fontWeight: WEIGHT.semibold,
            fontVariant: TABULAR,
          }}
        >
          {summary.primary}
        </Text>
      </View>
      {summary.usedFraction !== null ? (
        <View
          accessibilityRole="progressbar"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.round(summary.usedFraction * 100)}
          style={{
            height: 4,
            borderRadius: RADIUS.xs,
            backgroundColor: role.track,
            overflow: "hidden",
          }}
        >
          <View
            style={{
              height: "100%",
              width: `${Math.round(summary.usedFraction * 1000) / 10}%`,
              borderRadius: RADIUS.xs,
              backgroundColor: barColor,
              opacity: balance.tone === "danger" || balance.tone === "warning" ? 0.9 : 0.65,
            }}
          />
        </View>
      ) : null}
      {meta ? (
        <Text style={{ color: role.muted, ...TEXT.xs, fontVariant: TABULAR }}>
          {meta}
        </Text>
      ) : null}
    </View>
  );
}

function PoolBalancesCard({
  theme,
  pool,
  color,
  now,
}: {
  readonly theme: PluginTheme;
  readonly pool: LimitPool;
  readonly color: string;
  readonly now: number;
}) {
  const accountsWithBalances = pool.accounts.filter(
    (account) => account.balances !== undefined && account.balances.length > 0,
  );
  if (accountsWithBalances.length === 0) return null;
  const showAccount = accountsWithBalances.length > 1;
  return (
    <View style={[innerCard(theme), { gap: GAP.group }]}>
      <Text style={{ color: roles(theme).foreground, ...TEXT.sm, fontWeight: WEIGHT.medium }}>
        Balances
      </Text>
      <View style={{ gap: GAP.group }}>
        {accountsWithBalances.flatMap((account) =>
          (account.balances ?? []).map((balance) => (
            <BalanceEntryRow
              key={`${account.key}:${balance.id}`}
              theme={theme}
              balance={balance}
              accountLabel={showAccount ? account.displayName : undefined}
              accentColor={color}
              now={now}
            />
          )),
        )}
      </View>
    </View>
  );
}

const PoolSection = memo(function PoolSection({
  theme,
  compact,
  pool,
  now,
  displayMode,
  quotaHistoryByDays,
  onRequestHistoryDays,
  onPrefetchHistoryDays,
  refresh,
}: {
  readonly theme: PluginTheme;
  readonly compact: boolean;
  readonly pool: LimitPool;
  readonly now: number;
  readonly displayMode: LimitDisplayMode;
  readonly quotaHistoryByDays?: QuotaHistoryByDays;
  readonly onRequestHistoryDays?: (days: QuotaHistoryDays) => void;
  readonly onPrefetchHistoryDays?: (days: QuotaHistoryDays) => void;
  readonly refresh?: AccountRefresh;
}) {
  // Accounts of a shared card are refreshed from their segment; here they only show progress.
  const only = pool.accounts.length === 1 ? pool.accounts[0]!.reportId : undefined;
  const refreshing = pool.accounts.find(
    (account) => account.reportId !== undefined && account.reportId === refresh?.pending,
  );
  const provider = knownProvider(pool.driver);
  const color = provider ? providerColors(theme)[provider] : roles(theme).foreground;
  const windows = useMemo(() => displayLimitWindows(pool), [pool]);
  return (
    <CardFrame theme={theme}>
      <CardHeader
        theme={theme}
        driver={pool.driver}
        action={
          <RefreshAccountButton
            theme={theme}
            name={pool.label}
            reportId={only ?? refreshing?.reportId}
            refresh={refresh}
          />
        }
      >
        <SensitiveText text={pool.label} />
      </CardHeader>
      {windows.map((row) => (
        <PoolWindowCard
          key={`${row.kind}:${row.id}`}
          theme={theme}
          compact={compact}
          parentPool={pool}
          pool={row}
          color={color}
          now={now}
          displayMode={displayMode}
          quotaHistoryByDays={quotaHistoryByDays}
          onRequestHistoryDays={onRequestHistoryDays}
          onPrefetchHistoryDays={onPrefetchHistoryDays}
        />
      ))}
      <PoolBalancesCard theme={theme} pool={pool} color={color} now={now} />
    </CardFrame>
  );
});

const BalanceCard = memo(function BalanceCard({
  theme,
  balance,
  now,
  refresh,
}: {
  readonly theme: PluginTheme;
  readonly balance: LimitBalance;
  readonly now: number;
  readonly refresh?: AccountRefresh;
}) {
  const role = roles(theme);
  const provider = knownProvider(balance.driver);
  const color = provider ? providerColors(theme)[provider] : role.foreground;
  const entries = balance.balances ?? [];
  return (
    <CardFrame theme={theme}>
      <CardHeader
        theme={theme}
        driver={balance.driver}
        action={
          <RefreshAccountButton
            theme={theme}
            name={balance.providerLabel}
            reportId={balance.reportId}
            refresh={refresh}
          />
        }
      >
        <SensitiveText text={balance.displayName} />
      </CardHeader>
      {entries.length > 0 ? (
        <View style={[innerCard(theme), { gap: GAP.group }]}>
          {entries.map((entry) => (
            <BalanceEntryRow
              key={entry.id}
              theme={theme}
              balance={entry}
              accentColor={color}
              now={now}
            />
          ))}
        </View>
      ) : null}
      {balance.details.length > 0 ? (
        <View
          style={[
            innerCard(theme),
            { flexDirection: "row", flexWrap: "wrap", columnGap: GAP.spacious, rowGap: GAP.group },
          ]}
        >
          {balance.details.map((detail) => (
            <View key={detail.id} style={{ gap: GAP.inline }}>
              <Text style={{ color: role.muted, ...TEXT.sm }}>
                {detail.label}
              </Text>
              <Text
                style={{
                  color:
                    detail.tone === "danger" ? role.destructive : role.foreground,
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
      ) : null}
    </CardFrame>
  );
});

const ProblemCard = memo(function ProblemCard({
  theme,
  problem,
  refresh,
}: {
  readonly theme: PluginTheme;
  readonly problem: LimitProblem;
  readonly refresh?: AccountRefresh;
}) {
  return (
    <CardFrame theme={theme}>
      <CardHeader
        theme={theme}
        driver={problem.driver}
        status={problem.status}
        action={
          <RefreshAccountButton
            theme={theme}
            name={problem.providerLabel}
            reportId={problem.reportId}
            refresh={refresh}
          />
        }
      >
        <SensitiveText text={problem.displayName} />
      </CardHeader>
      <WarningBox theme={theme} messages={[problem.message]} />
    </CardFrame>
  );
});

const CARD_GAP = GAP.section;

/** A provider's pooled limits, one login's balance, or a login it could not read. */
type LimitCard =
  | { readonly kind: "pool"; readonly key: string; readonly pool: LimitPool }
  | { readonly kind: "balance"; readonly key: string; readonly balance: LimitBalance }
  | { readonly kind: "problem"; readonly key: string; readonly problem: LimitProblem };

function latestFetchedAt(providers: readonly ProviderUsage[]): number | null {
  let latest: number | null = null;
  for (const usage of providers) {
    if (!usage.fetchedAt) continue;
    const parsed = Date.parse(usage.fetchedAt);
    if (!Number.isFinite(parsed)) continue;
    if (latest === null || parsed > latest) latest = parsed;
  }
  return latest;
}

function normalizeNotices(notices: readonly string[], hasPageReadTime: boolean): readonly string[] {
  if (!hasPageReadTime) return notices;
  const seen = new Set<string>();
  const cleaned: string[] = [];
  for (const notice of notices) {
    const trimmed = notice.replace(/\s+\u2014\s+showing limits read [^]+$/, "");
    if (seen.has(trimmed)) continue;
    seen.add(trimmed);
    cleaned.push(trimmed);
  }
  return cleaned;
}

function limitCards(
  pools: readonly LimitPool[],
  balances: readonly LimitBalance[],
  problems: readonly LimitProblem[],
): LimitCard[] {
  const sortedBalances = [...balances].sort((left, right) =>
    left.displayName.localeCompare(right.displayName),
  );
  const sortedProblems = [...problems].sort((left, right) =>
    left.displayName.localeCompare(right.displayName),
  );
  return [
    ...pools.map((pool) => ({ kind: "pool" as const, key: `pool:${pool.driver}`, pool })),
    ...sortedBalances.map((balance) => ({
      kind: "balance" as const,
      key: `balance:${balance.key}`,
      balance,
    })),
    ...sortedProblems.map((problem) => ({
      kind: "problem" as const,
      key: `problem:${problem.key}`,
      problem,
    })),
  ];
}

export const LimitsView = memo(function LimitsView({
  theme,
  compact,
  providers,
  credits,
  logins,
  antigravityLogins,
  quotaHistoryByDays,
  onRequestHistoryDays,
  onPrefetchHistoryDays,
  machine,
  visible,
  now,
  displayMode = "remaining",
  refresh,
  onRedeemed,
}: {
  readonly theme: PluginTheme;
  readonly compact: boolean;
  readonly providers: readonly ProviderUsage[];
  readonly credits: ResetCreditList | undefined;
  readonly logins: readonly ClaudeLoginLimits[] | undefined;
  readonly antigravityLogins?: readonly AntigravityLoginLimits[] | undefined;
  readonly quotaHistoryByDays?: QuotaHistoryByDays;
  readonly onRequestHistoryDays?: (days: QuotaHistoryDays) => void;
  readonly onPrefetchHistoryDays?: (days: QuotaHistoryDays) => void;
  /** The host the limits were read on. */
  readonly machine?: string;
  readonly visible: ReadonlySet<QuotaProvider>;
  readonly now: number;
  readonly displayMode?: LimitDisplayMode;
  readonly refresh?: AccountRefresh;
  readonly onRedeemed: (reportId?: string) => void;
}) {
  const model = useMemo(
    () => limitsModel(providers, visible, now, credits, logins, antigravityLogins, machine),
    [providers, visible, now, credits, logins, antigravityLogins, machine],
  );
  const readAt = useMemo(() => latestFetchedAt(providers), [providers]);
  const cards = useMemo(() => limitCards(model.pools, model.balances, model.problems), [model]);
  const notices = useMemo(
    () => normalizeNotices(model.notices, readAt !== null),
    [model, readAt],
  );
  return (
    <SegmentPopoverRoot
      theme={theme}
      now={now}
      displayMode={displayMode}
      refresh={refresh}
      onRedeemed={onRedeemed}
    >
      <View style={{ gap: CARD_GAP }}>
        {readAt !== null && cards.length > 0 ? (
          <Text
            style={[
              textStyles(theme).label,
              { minHeight: TEXT.xs.lineHeight, fontVariant: TABULAR },
            ]}
          >
            {`Read at ${formatShortTime(readAt)}`}
          </Text>
        ) : null}
        {model.empty ? (
          <Text style={textStyles(theme).muted}>No provider reports subscription limits.</Text>
        ) : null}
        {cards.length > 0 ? (
          <View style={{ gap: CARD_GAP }}>
            {cards.map((card) => {
              if (card.kind === "pool") {
                return (
                  <PoolSection
                    key={card.key}
                    theme={theme}
                    compact={compact}
                    pool={card.pool}
                    now={now}
                    displayMode={displayMode}
                    quotaHistoryByDays={quotaHistoryByDays}
                    onRequestHistoryDays={onRequestHistoryDays}
                    onPrefetchHistoryDays={onPrefetchHistoryDays}
                    refresh={refresh}
                  />
                );
              }
              if (card.kind === "balance") {
                return (
                  <BalanceCard
                    key={card.key}
                    theme={theme}
                    balance={card.balance}
                    now={now}
                    refresh={refresh}
                  />
                );
              }
              return (
                <ProblemCard
                  key={card.key}
                  theme={theme}
                  problem={card.problem}
                  refresh={refresh}
                />
              );
            })}
          </View>
        ) : null}
        {notices.length > 0 ? <WarningBox theme={theme} messages={notices} /> : null}
      </View>
    </SegmentPopoverRoot>
  );
});
