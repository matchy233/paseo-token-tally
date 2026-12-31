import type { PluginTheme } from "@getpaseo/plugin";
import { memo, type ReactNode, useMemo, useState } from "react";
import { Text, View } from "react-native";
import type { QuotaProvider, QuotaWindowSeries } from "../shared/contracts/quota.js";
import { PROVIDER_LABELS } from "./aggregate.js";
import type { ChartStyle } from "./chart.js";
import { historyPlotHeight, PLAN_LOOK, QuotaPlot, useQuotaPlot } from "./HistoryPlot.js";
import { ProviderMark, providerColors } from "./providers.js";
import { ensureChartContrast } from "./quotaChart.js";
import {
  formatRelativeTime,
  formatShortDate,
  formatShortDateTime,
  quotaSeriesKey,
  sortQuotaSeries,
} from "./quotaSnapshots.js";
import { redactText, sensitiveParts } from "./redaction.js";
import { GAP, ICON, RADIUS, roles, space, WEIGHT } from "./scale.js";
import { figures, font, row } from "./style.js";
import { CARD_PADDING, cardSurface } from "./surfaces.js";
import { SelectMenu } from "./menu.js";
import { CENTERED_STATE, Segmented, textStyles, useMeasuredWidth } from "./ui.js";

const DAY_MS = 86_400_000;
const HEADLINE_ROW_MIN_HEIGHT = 58;
const INNER_PANEL_MIN_HEIGHT =
  CARD_PADDING * 2 + HEADLINE_ROW_MIN_HEIGHT + GAP.section + historyPlotHeight(PLAN_LOOK);
const CARD_MIN_HEIGHT = 438;

const STYLE_OPTIONS = [
  { value: "line", label: "Line" },
  { value: "bar", label: "Bar" },
] as const;
const DAY_OPTIONS = [
  { value: "7", label: "7d" },
  { value: "30", label: "30d" },
] as const;

export interface PlanUsageHistoryChartProps {
  readonly theme: PluginTheme;
  readonly compact: boolean;
  readonly series: readonly QuotaWindowSeries[];
  readonly visible: ReadonlySet<QuotaProvider>;
  readonly days: 7 | 30;
  readonly onDaysChange?: (days: 7 | 30) => void;
  readonly chartStyle?: ChartStyle;
  readonly onChartStyleChange?: (style: ChartStyle) => void;
  readonly now: number;
  readonly loading?: boolean;
  readonly error?: unknown;
  /** Optional `provider\0email` → 1-based profile index matching the limit cards. */
  readonly accountProfiles?: ReadonlyMap<string, number>;
}

/**
 * Names every series by provider, account and window. Accounts named by an email read "Profile N",
 * with the number their limit card has, else the lowest one still free.
 */
function seriesLabels(
  ordered: readonly QuotaWindowSeries[],
  known: ReadonlyMap<string, number> = new Map(),
): string[] {
  const numbers = new Map<string, number>();
  const taken = new Set([...known].map(([key, number]) => `${key.split("\0")[0]}\0${number}`));
  const numberOf = ({ provider, accountKey }: QuotaWindowSeries, label: string, email: string) => {
    const ids = [accountKey.trim(), label, email].map(
      (name) => `${provider}\0${name.toLowerCase()}`,
    );
    let number = numbers.get(ids[0]!) ?? ids.map((id) => known.get(id)).find(Boolean);
    for (let free = 1; number === undefined; free += 1) {
      if (!taken.has(`${provider}\0${free}`)) number = free;
    }
    taken.add(`${provider}\0${number}`);
    numbers.set(ids[0]!, number);
    return number;
  };
  const accounts = ordered.map((entry) => {
    const label = entry.accountLabel.trim();
    const email = sensitiveParts(label).find(({ sensitive }) => sensitive)?.text;
    if (email) return `Profile ${numberOf(entry, label, email)}`;
    return label.toLowerCase() === entry.provider ? "" : label;
  });
  return ordered.map(({ provider, windowId, windowLabel }, index) => {
    const alike = ordered.filter(
      (other) => other.provider === provider && other.windowId === windowId,
    );
    const account = alike.length > 1 ? accounts[index] : "";
    return [PROVIDER_LABELS[provider], account, redactText(windowLabel)]
      .filter(Boolean)
      .join(" · ");
  });
}

const ResetMetaBadge = ({
  theme,
  label,
  primary,
  secondary,
}: {
  readonly theme: PluginTheme;
  readonly label: string;
  readonly primary: string;
  readonly secondary?: string | undefined;
}) => {
  const role = roles(theme);
  return (
    <View
      style={{
        padding: space(2),
        borderRadius: RADIUS.md,
        borderWidth: 1,
        borderColor: role.border,
        backgroundColor: role.container,
        gap: GAP.inline,
      }}
    >
      <Text style={font(role.muted, "caption")}>{label}</Text>
      <Text style={figures(role.foreground, "bodyStrong")}>{primary}</Text>
      {secondary ? <Text style={figures(role.muted, "caption")}>{secondary}</Text> : null}
    </View>
  );
};

/** The share left, when the allowance was and will be reset, and the plot. */
function PlanHeadline({
  theme,
  compact,
  series,
  label,
  now,
}: Pick<PlanUsageHistoryChartProps, "theme" | "compact" | "now"> & {
  readonly series: QuotaWindowSeries;
  readonly label: string;
}) {
  const role = roles(theme);
  const text = textStyles(theme);
  const { currentRemainingPct, historyThroughMs, mostRecentResetAtMs, nextResetAtMs } = series;
  const reasonNote = { scheduled: "", credit_redeemed: " · credit", rebound: " · bonus" };
  const resetNote = series.mostRecentResetObserved
    ? reasonNote[series.mostRecentResetReason ?? "scheduled"]
    : " (est.)";
  return (
    <View
      style={{
        minHeight: HEADLINE_ROW_MIN_HEIGHT,
        flexDirection: compact ? "column" : "row",
        alignItems: "flex-start",
        justifyContent: "space-between",
        gap: GAP.group,
      }}
    >
      <View style={{ gap: GAP.inline }}>
        <View style={row(GAP.related, { alignItems: "baseline", flexWrap: "wrap" })}>
          <Text style={figures(role.foreground, "pageFigure")}>
            {currentRemainingPct === null ? "—" : `${Math.round(currentRemainingPct)}%`}
          </Text>
          <Text style={text.label}>
            {`${label}${series.planLabel ? ` (${redactText(series.planLabel)})` : ""}`}
          </Text>
        </View>
        <Text style={text.label}>
          {historyThroughMs === null
            ? "No snapshots yet"
            : `History through ${formatShortDateTime(historyThroughMs)}`}
        </Text>
      </View>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: GAP.related }}>
        <ResetMetaBadge
          theme={theme}
          label="Most recent reset"
          primary={
            mostRecentResetAtMs === null
              ? "Not observed yet"
              : formatShortDateTime(mostRecentResetAtMs)
          }
          secondary={
            mostRecentResetAtMs === null
              ? undefined
              : `${formatRelativeTime(mostRecentResetAtMs, now)}${resetNote}`
          }
        />
        {nextResetAtMs !== null && nextResetAtMs > now ? (
          <ResetMetaBadge
            theme={theme}
            label="Next reset"
            primary={formatRelativeTime(nextResetAtMs, now)}
            secondary={formatShortDateTime(nextResetAtMs)}
          />
        ) : null}
      </View>
    </View>
  );
}

export const PlanUsageHistoryChart = memo(function PlanUsageHistoryChart({
  theme,
  compact,
  series,
  visible,
  days,
  onDaysChange,
  chartStyle,
  onChartStyleChange,
  now,
  loading = false,
  error,
  accountProfiles,
}: PlanUsageHistoryChartProps) {
  const role = roles(theme);
  const text = textStyles(theme);
  const [ownStyle, setOwnStyle] = useState<ChartStyle>("line");
  const mode = chartStyle ?? ownStyle;
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [width, onLayout] = useMeasuredWidth("quota-history-chart");
  const options = useMemo(() => {
    const ordered = sortQuotaSeries(series, visible);
    const labels = seriesLabels(ordered, accountProfiles);
    return ordered.map((entry, index) => ({
      entry,
      value: quotaSeriesKey(entry),
      label: labels[index]!,
      leading: <ProviderMark provider={entry.provider} size={ICON["3.5"]} theme={theme} />,
    }));
  }, [series, visible, accountProfiles, theme]);
  const active = options.find(({ value }) => value === selectedKey) ?? options[0];
  const color = useMemo(
    () =>
      active
        ? ensureChartContrast(
            providerColors(theme)[active.entry.provider],
            role.background,
            role.foreground,
          )
        : role.foreground,
    [active?.entry.provider, theme],
  );
  const data = useQuotaPlot(active?.entry ?? null, PLAN_LOOK, width, mode, color, compact);

  let content: ReactNode;
  if (active && data) {
    const { bars } = active.entry;
    const dateAt = (index: number, daysAgo: number) =>
      formatShortDate(bars[index]?.bucketStartMs ?? now - daysAgo * DAY_MS);
    content = (
      <>
        <PlanHeadline
          theme={theme}
          compact={compact}
          series={active.entry}
          label={active.label}
          now={now}
        />
        <QuotaPlot
          theme={theme}
          data={data}
          label={redactText(
            `Plan usage history chart for ${active.label}. Point at or tap to inspect values.`,
          )}
          dates={[dateAt(0, days), dateAt(Math.floor(bars.length / 2), days / 2)]}
          resetKey={[active.value, days, mode].join(" ")}
          onLayout={onLayout}
        />
      </>
    );
  } else {
    const message = error instanceof Error ? error.message : error ? String(error) : "";
    const failed = !loading && message !== "";
    content = (
      <View
        testID="quota-history-state-viewport"
        style={{ ...CENTERED_STATE, flex: 1, minHeight: PLAN_LOOK.height }}
      >
        <Text
          accessibilityRole={failed ? "alert" : undefined}
          style={[
            font(failed ? role.destructive : role.muted, "label"),
            !loading && { textAlign: "center" },
          ]}
        >
          {loading
            ? "Loading plan usage history…"
            : failed
              ? `Unable to load plan usage history: ${redactText(message)}`
              : "Quota history records automatically as agents run and when Limits is opened."}
        </Text>
      </View>
    );
  }

  return (
    <View
      testID="quota-history-card"
      style={{ minHeight: CARD_MIN_HEIGHT, ...cardSurface(role, "outer"), gap: GAP.section }}
    >
      <View
        style={{
          flexDirection: "row",
          flexWrap: "wrap",
          alignItems: "flex-start",
          justifyContent: "space-between",
          gap: GAP.related,
          zIndex: 40,
        }}
      >
        <View style={{ gap: GAP.inline, flexShrink: 1 }}>
          <Text style={font(role.foreground, "total", { fontWeight: WEIGHT.semibold })}>
            Recent plan usage
          </Text>
          <Text style={text.label}>How your activity draws down your allowance</Text>
        </View>
        <View style={row(GAP.related)}>
          <Segmented
            theme={theme}
            label="Quota chart style"
            value={mode}
            onChange={onChartStyleChange ?? setOwnStyle}
            options={STYLE_OPTIONS}
          />
          {onDaysChange ? (
            <Segmented
              theme={theme}
              label="Quota history window"
              value={days === 7 ? "7" : "30"}
              onChange={(next) => onDaysChange(next === "7" ? 7 : 30)}
              options={DAY_OPTIONS}
            />
          ) : null}
        </View>
      </View>
      {/* The selector and panel keep their height in every state, so nothing jumps. */}
      <View testID="quota-history-selector-row" style={row(0, { minHeight: space(7), zIndex: 35 })}>
        {active ? (
          <SelectMenu
            theme={theme}
            label="Quota series"
            options={options}
            value={active.value}
            onChange={setSelectedKey}
            align="start"
            outline
            menuMinWidth={240}
          />
        ) : null}
      </View>
      <View
        testID="quota-history-panel"
        style={{
          minHeight: INNER_PANEL_MIN_HEIGHT,
          ...cardSurface(role, "inner"),
          gap: GAP.section,
        }}
      >
        {content}
      </View>
    </View>
  );
});
