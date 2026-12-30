// Ported from T3 Code (MIT, Copyright (c) 2026 T3 Tools Inc.):
// apps/web/src/components/usage/UsagePage.tsx (UsageOverview).
import type { PluginTheme } from "@getpaseo/plugin";
import { Icon } from "@getpaseo/plugin/client/ui";
import { memo, useMemo } from "react";
import { ActivityIndicator, Pressable, Text, View } from "react-native";
import {
  costTypeSegments,
  hasSpeedCost,
  metricValue,
  rankProviders,
  tokenTypeSegments,
} from "./aggregate.js";
import type { ChartStyle } from "./chart.js";
import { overviewChange, rowChange } from "./comparison.js";
import {
  formatMetric,
  formatPercent,
  formatTokenCount,
  formatTokens,
  formatUsd,
} from "./format.js";
import { cacheSavingsText, counted } from "./modelDetails.js";
import { Dot } from "./plot.js";
import { PROVIDER_LABELS, ProviderMark, providerColors } from "./providers.js";
import { overviewDimensions, overviewLayout } from "./responsive.js";
import { GAP, ICON, roles, space, TEXT } from "./scale.js";
import { ShareBar, SpeedCostBar } from "./ShareBar.js";
import { figures, font, row, spread } from "./style.js";
import { floatingSurface } from "./surfaces.js";
import {
  ChangeNote,
  Section,
  Segmented,
  textStyles,
  useMeasuredWidth,
  useTooltipTrigger,
} from "./ui.js";
import { type BreakdownProps, UsageBreakdown } from "./UsageBreakdown.js";
import { UsageChart } from "./UsageChart.js";
import { rangeKey } from "./window.js";

interface OverviewProps extends BreakdownProps {
  /** True when refreshed figures for a newly selected range are still loading. */
  readonly pending?: boolean;
  readonly notices: readonly string[];
  /** What a machine that keeps too little history leaves out. Shown where the change goes. */
  readonly historyNote?: string;
  readonly onOpenHistory?: () => void;
  readonly onChartStyleChange?: (style: ChartStyle) => void;
}

type SummaryProps = Pick<OverviewProps, "theme" | "overview" | "metric" | "comparison">;

const CHART_STYLE_OPTIONS = [
  { value: "line", label: "Line" },
  { value: "bar", label: "Bar" },
] as const;

/** Keeps its height while there is no change to show. */
const CHANGE_LINE = { minHeight: TEXT.xs.lineHeight, justifyContent: "center" } as const;

const sessionsLabel = (count: number | null) => (count === null ? "" : counted(count, "session"));

/** T3's tooltip-style popover on the API estimate: it opens on hover or press, above the icon. */
function UnpricedInfo({ theme, share }: { readonly theme: PluginTheme; readonly share: number }) {
  const role = roles(theme);
  const { open, trigger } = useTooltipTrigger();
  return (
    <View>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Unpriced usage details"
        hitSlop={8}
        {...trigger}
      >
        <Icon name="Info" size={ICON["3"]} color={role.muted} />
      </Pressable>
      {open ? (
        <View
          pointerEvents="none"
          style={{
            position: "absolute",
            bottom: ICON["3"] + space(1),
            left: -160,
            right: -160,
            alignItems: "center",
            zIndex: 30,
          }}
        >
          <View
            style={{
              ...floatingSurface(role, "hint"),
              paddingHorizontal: space(2),
              paddingVertical: space(1),
            }}
          >
            <Text style={font(role.foreground, "xs")}>
              {`API estimate excludes ${formatPercent(share)} unpriced records.`}
            </Text>
          </View>
        </View>
      ) : null}
    </View>
  );
}

const Headline = memo(function Headline({
  theme,
  overview,
  metric,
  comparison,
  historyNote,
  onOpenHistory,
}: SummaryProps & Pick<OverviewProps, "historyNote" | "onOpenHistory">) {
  const { label } = textStyles(theme);
  const { sessions, records, unpricedRecords } = overview;
  const cost = metric === "cost";
  return (
    <View style={{ gap: GAP.inline }}>
      <Text style={figures(roles(theme).foreground, "4xl", "semibold")}>
        {formatMetric(metric, metricValue(overview, metric))}
      </Text>
      <View style={CHANGE_LINE}>
        {historyNote && onOpenHistory ? (
          <Pressable accessibilityRole="link" hitSlop={6} onPress={onOpenHistory}>
            <Text style={[label, { textDecorationLine: "underline" }]}>{historyNote}</Text>
          </Pressable>
        ) : (
          <ChangeNote
            theme={theme}
            long
            change={overviewChange(comparison, overview, (usage) => metricValue(usage, metric))}
          />
        )}
      </View>
      <View style={row(GAP.inline)}>
        <Text style={label}>
          {[sessionsLabel(sessions), cost && "API estimate"].filter(Boolean).join(" · ")}
        </Text>
        {cost && unpricedRecords > 0 ? (
          <UnpricedInfo theme={theme} share={unpricedRecords / records} />
        ) : null}
      </View>
    </View>
  );
});

const ProviderRows = memo(function ProviderRows({
  theme,
  overview,
  metric,
  comparison,
}: SummaryProps) {
  const { foreground, muted } = roles(theme);
  const colors = providerColors(theme);
  return rankProviders(overview.providers, metric).map((entry) => {
    const { provider, sessions, costUsd, costShare, totalTokens, tokenShare } = entry;
    return (
      <View key={provider} style={{ gap: GAP.inline }}>
        <View style={spread(GAP.section)}>
          <View style={row(GAP.related, { flexShrink: 1 })}>
            <Dot fill={colors[provider]} />
            <ProviderMark provider={provider} size={ICON["4"]} theme={theme} />
            <Text numberOfLines={1} style={font(foreground, "sm", undefined, { flexShrink: 1 })}>
              {PROVIDER_LABELS[provider]}
              <Text style={figures(muted, "2xs")}>
                {sessions === null ? "" : `  ${sessionsLabel(sessions)}`}
              </Text>
            </Text>
          </View>
          <Text style={figures(foreground, "sm", "medium")}>
            {formatMetric(metric, metricValue(entry, metric))}
          </Text>
        </View>
        <View style={row(GAP.related, { flexWrap: "wrap" })}>
          <Text style={textStyles(theme).label}>
            {metric === "cost"
              ? `${formatPercent(costShare)} of cost · ${formatTokenCount(totalTokens)}`
              : `${formatPercent(tokenShare)} of tokens · ${formatUsd(costUsd)}`}
          </Text>
          <ChangeNote
            theme={theme}
            change={rowChange(comparison, "providers", provider, entry, metric)}
          />
        </View>
      </View>
    );
  });
});

const TOTALS = [
  ["Processed tokens", "totalTokens"],
  ["Cached input", "cachedInputTokens"],
  ["Uncached input", "uncachedInputTokens"],
  ["Output", "outputTokens"],
  ["Cache savings", "cacheSavingsUsd"],
] as const;

const Totals = memo(function Totals({
  theme,
  overview,
  comparison,
  columns,
  inset,
}: Omit<SummaryProps, "metric"> & { readonly columns: 2 | 5; readonly inset: number }) {
  const { label, figure } = textStyles(theme);
  // Unknown savings have no change, neither from the window before nor to this one.
  const savingsKnown = [overview, comparison?.overview].every(
    (usage) => usage?.cacheSavingsStatus !== "unavailable",
  );
  return (
    <Section theme={theme} title="Totals">
      <View
        style={{
          flexDirection: "row",
          flexWrap: "wrap",
          rowGap: GAP.section,
          paddingVertical: space(1),
        }}
      >
        {TOTALS.map(([title, key]) => (
          <View
            key={key}
            style={{
              width: columns === 2 ? "50%" : "20%",
              paddingRight: inset,
              gap: GAP.inline,
            }}
          >
            <Text style={label}>{title}</Text>
            <Text style={figure}>
              {key === "cacheSavingsUsd" ? cacheSavingsText(overview) : formatTokens(overview[key])}
            </Text>
            <View style={CHANGE_LINE}>
              <ChangeNote
                theme={theme}
                change={
                  key !== "cacheSavingsUsd" || savingsKnown
                    ? overviewChange(comparison, overview, (usage) => usage[key])
                    : null
                }
              />
            </View>
          </View>
        ))}
      </View>
    </Section>
  );
});

export const UsageOverview = memo(function UsageOverview(props: OverviewProps) {
  const { theme, compact, overview, metric, resolution, comparison, chartStyle } = props;
  const [contentWidth, onLayout, ref] = useMeasuredWidth("overview");
  const layout = overviewLayout(contentWidth, compact);
  const dimensions = overviewDimensions(layout.spacious);
  const { providers, shares } = useMemo(
    () => ({
      providers: overview.providers.map(({ provider }) => provider),
      shares: {
        cost: { segments: costTypeSegments(overview), format: formatUsd },
        tokens: { segments: tokenTypeSegments(overview), format: formatTokens },
      },
    }),
    [overview],
  );
  const text = textStyles(theme);
  const summary = { theme, overview, metric, comparison };
  const tokens = metric === "tokens";
  const besideHero = layout.heroSideBySide;
  const half = {
    width: layout.shareBarFullWidth ? "100%" : "50%",
    paddingRight: layout.shareBarFullWidth ? 0 : dimensions.gap,
  } as const;
  return (
    <View ref={ref} onLayout={onLayout} style={{ gap: dimensions.gap }}>
      <View style={{ flexDirection: besideHero ? "row" : "column", gap: dimensions.heroGap }}>
        <View style={{ width: besideHero ? dimensions.headline : "100%", gap: space(5) }}>
          <Headline
            {...summary}
            historyNote={props.historyNote}
            onOpenHistory={props.onOpenHistory}
          />
          <ProviderRows {...summary} />
        </View>
        <View style={{ flex: besideHero ? 1 : undefined, gap: GAP.group }}>
          <View style={spread(GAP.related)}>
            <View style={row(GAP.related, { flexShrink: 1 })}>
              <Text
                accessibilityRole="header"
                numberOfLines={1}
                style={[text.sectionTitle, { flexShrink: 1 }]}
              >
                {`${resolution === "hour" ? "Hourly" : "Daily"} ${tokens ? "processed tokens" : "cost"}`}
              </Text>
              {props.pending ? (
                <View pointerEvents="none" accessibilityLiveRegion="polite" style={row(GAP.inline)}>
                  <ActivityIndicator size={ICON["3"]} color={roles(theme).muted} />
                  <Text style={text.label}>Updating…</Text>
                </View>
              ) : null}
            </View>
            {props.onChartStyleChange ? (
              <Segmented
                theme={theme}
                label="Chart style"
                value={chartStyle ?? "line"}
                onChange={props.onChartStyleChange}
                options={CHART_STYLE_OPTIONS}
              />
            ) : null}
          </View>
          <UsageChart
            theme={theme}
            periods={overview.periods}
            providers={providers}
            metric={metric}
            resolution={resolution}
            chartStyle={chartStyle}
            resetKey={rangeKey(props.range)}
          />
        </View>
      </View>
      <Totals
        theme={theme}
        overview={overview}
        comparison={comparison}
        columns={layout.totalsColumns}
        inset={dimensions.totalInset}
      />
      {overview.totalTokens > 0 ? (
        <View style={{ flexDirection: "row", flexWrap: "wrap", rowGap: GAP.spacious }}>
          <View style={half}>
            <ShareBar
              theme={theme}
              title={tokens ? "Tokens by type" : "Cost by type"}
              {...shares[metric]}
              alternate={shares[tokens ? "cost" : "tokens"]}
            />
          </View>
          {hasSpeedCost(overview.speedCost) ? (
            // Keeps its place, so that a change of the metric moves nothing below.
            <View
              aria-hidden={tokens}
              pointerEvents={tokens ? "none" : "auto"}
              style={[half, tokens && { opacity: 0 }]}
            >
              <SpeedCostBar theme={theme} cost={overview.speedCost} />
            </View>
          ) : null}
        </View>
      ) : null}
      <UsageBreakdown {...props} contentWidth={contentWidth} />
      {props.notices.length > 0 ? (
        <View style={{ gap: GAP.inline }}>
          {props.notices.map((notice) => (
            <Text key={notice} style={text.muted}>
              {notice}
            </Text>
          ))}
        </View>
      ) : null}
    </View>
  );
});
