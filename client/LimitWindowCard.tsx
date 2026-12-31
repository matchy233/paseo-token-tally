// Ported from T3 Code (MIT, Copyright (c) 2026 T3 Tools Inc.): PoolWindowCard of
// apps/web/src/components/usage/UsageLimitsPooled.tsx and the pace icon of UsageLimits.tsx.
import type { PluginTheme } from "@getpaseo/plugin";
import { Icon } from "@getpaseo/plugin/client/ui";
import { memo, useCallback, useState } from "react";
import { Pressable, Text, View } from "react-native";
import { withAlpha } from "./glass.js";
import { nextRefill } from "./limitCards.js";
import {
  type LimitPace,
  type LimitPool,
  type LimitPoolWindow,
  memberCycleBounds,
} from "./limits.js";
import { formatDuration } from "./limitsCopy.js";
import { type LimitLook, PoolBar } from "./PoolBar.js";
import { GAP, ICON_BUTTON, roles, space, TYPE, WEIGHT } from "./scale.js";
import { figures, font, row, spread } from "./style.js";
import { cardSurface, floatingSurface } from "./surfaces.js";
import { CENTERED_STATE, Segmented, useTooltipTrigger } from "./ui.js";
import type { LimitsData } from "./useLimitsData.js";
import { WindowHistoryChart } from "./WindowHistoryChart.js";
import {
  historyDaysForRange,
  isShortLimitWindow,
  type WindowHistoryRange,
  type WindowViewMode,
} from "./windowHistory.js";

const VIEWS = [
  { value: "now", label: "Progress" },
  { value: "line", label: "Line" },
  { value: "bar", label: "Bar" },
] as const;

const PACE: Record<LimitPace, readonly [icon: string, title: string, detail: string]> = {
  ahead: ["TrendingUp", "Ahead of pace", "Spending faster than the window elapses"],
  on: ["Gauge", "On pace", "Spending in line with the window"],
  under: ["TrendingDown", "Under pace", "Headroom left for the rest of the window"],
};

/** At most. Centered over the icon, the tooltip stays on a phone's screen. */
const TOOLTIP_WIDTH = 240;

function PaceIcon({
  theme,
  pace,
  runsOutIn,
  tooltip: { open, trigger },
}: {
  readonly theme: PluginTheme;
  readonly pace: LimitPace | null;
  readonly runsOutIn: string | null;
  readonly tooltip: ReturnType<typeof useTooltipTrigger>;
}) {
  const role = roles(theme);
  const { size, icon: iconSize, borderRadius } = ICON_BUTTON.inline;
  const box = { width: size, height: size };
  if (!pace) return <View aria-hidden style={box} />;
  const [icon, title, meaning] = PACE[pace];
  const detail = runsOutIn ? `At this pace, runs out in ${runsOutIn}` : meaning;
  return (
    <View>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${title}: ${detail}`}
        hitSlop={4}
        {...trigger}
        style={{
          ...CENTERED_STATE,
          ...box,
          borderRadius,
          backgroundColor: open ? withAlpha(role.foreground, 0.08) : "transparent",
        }}
      >
        <Icon name={icon} size={iconSize} color={open ? role.foreground : role.muted} />
      </Pressable>
      {open ? (
        <View
          pointerEvents="none"
          style={{
            position: "absolute",
            bottom: 30,
            left: (size - TOOLTIP_WIDTH) / 2,
            width: TOOLTIP_WIDTH,
            alignItems: "center",
          }}
        >
          <View
            accessibilityRole="summary"
            style={{ ...floatingSurface(role, "tooltip"), gap: space(0.5) }}
          >
            <Text style={font(role.foreground, "label")}>{title}</Text>
            <Text style={font(role.muted, "label")}>{detail}</Text>
          </View>
        </View>
      ) : null}
    </View>
  );
}

/** One window of a provider: what is left of it, its bar, and how it went. */
export const LimitWindowCard = memo(function LimitWindowCard({
  compact,
  pool,
  window,
  history,
  ...look
}: LimitLook & {
  readonly compact: boolean;
  readonly pool: LimitPool;
  readonly window: LimitPoolWindow;
  readonly history: LimitsData["history"];
}) {
  const { theme, now, displayMode } = look;
  const role = roles(theme);
  const pace = useTooltipTrigger();
  const [view, setView] = useState<WindowViewMode>("now");
  const cycling = window.members.some((member) => memberCycleBounds(member.window, now) !== null);
  const [chosen, setChosen] = useState<WindowHistoryRange>(cycling ? "cycle" : "7");
  const range = chosen === "cycle" && !cycling ? "7" : chosen;
  const days = historyDaysForRange(range);
  const onRangeChange = useCallback(
    (next: WindowHistoryRange) => {
      setChosen(next);
      history.request(historyDaysForRange(next));
    },
    [history.request],
  );
  const { runsOutInMs } = window;
  const runsOutIn =
    runsOutInMs === null ? null : runsOutInMs < 60_000 ? "< 1m" : formatDuration(runsOutInMs);
  const refill = nextRefill(window, now);
  const used = displayMode === "used";
  return (
    <View style={[cardSurface(role, "inner"), { gap: GAP.group }]}>
      <View style={spread(GAP.related)}>
        <Text numberOfLines={1} style={font(role.foreground, "bodyStrong", { flexShrink: 1 })}>
          {window.label}
        </Text>
        {isShortLimitWindow(window) ? null : (
          <Segmented
            theme={theme}
            label={`${window.label} view`}
            options={VIEWS}
            value={view}
            onChange={(next) => {
              setView(next);
              if (next !== "now") history.request(days);
            }}
            onHoverOption={(next) => {
              if (next !== "now") history.prefetch(days);
            }}
          />
        )}
      </View>
      <View
        style={
          compact
            ? { gap: GAP.group }
            : {
                flexDirection: "row",
                alignItems: view === "now" ? "center" : "flex-start",
                gap: GAP.panel,
              }
        }
      >
        <View
          style={{
            width: compact ? undefined : 176,
            gap: GAP.inline,
            // The pace tooltip reaches over the bar.
            zIndex: pace.open ? 1 : undefined,
          }}
        >
          <View style={row(GAP.related, { alignItems: "baseline" })}>
            <Text style={figures(role.foreground, "cardFigure")}>
              {used ? window.usedPercent : window.remainingPercent}%
            </Text>
            <View style={row(GAP.inline)}>
              <Text style={font(role.muted, "body")}>{used ? "used" : "left"}</Text>
              <PaceIcon theme={theme} pace={window.pace} runsOutIn={runsOutIn} tooltip={pace} />
            </View>
          </View>
          <Text
            numberOfLines={1}
            style={figures(role.muted, "label", { minHeight: TYPE.label.lineHeight })}
          >
            {refill ? (
              <>
                <Text style={{ color: role.foreground, fontWeight: WEIGHT.medium }}>
                  ↻ +{refill.restoresPercent}%
                </Text>{" "}
                in {formatDuration(refill.at - now)}
              </>
            ) : null}
          </Text>
          {runsOutIn ? (
            <Text numberOfLines={1} style={figures(role.warning, "label")}>
              Runs out in {runsOutIn}
            </Text>
          ) : null}
        </View>
        <View style={{ flex: compact ? undefined : 1 }}>
          {view === "now" ? (
            <PoolBar {...look} pool={window} />
          ) : (
            <WindowHistoryChart
              theme={theme}
              compact={compact}
              pool={pool}
              window={window}
              now={now}
              mode={view}
              displayMode={displayMode}
              range={range}
              hasActiveCycle={cycling}
              onRangeChange={onRangeChange}
              history={history.byDays[days]}
            />
          )}
        </View>
      </View>
    </View>
  );
});
