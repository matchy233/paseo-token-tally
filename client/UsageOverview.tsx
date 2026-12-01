// Ported from T3 Code (MIT, Copyright (c) 2026 T3 Tools Inc.):
// apps/web/src/components/usage/UsagePage.tsx (UsageOverview) and UsageShareBar.tsx.
import type { PluginTheme } from "@getpaseo/plugin";
import { Icon } from "@getpaseo/plugin/client/ui";
import { useState } from "react";
import { Pressable, ScrollView, Text, View, type TextStyle } from "react-native";
import type { UsageResolution } from "../shared/usage.js";
import {
  breakdownPeriods,
  costTypeSegments,
  metricValue,
  rankProviders,
  sortModels,
  tokenTypeSegments,
  type ShareSegment,
  type UsageMetric,
  type UsageOverview as Overview,
} from "./aggregate.js";
import { formatCount, formatPercent, formatTokenCount, formatTokens, formatUsd } from "./format.js";
import { type Comparison, modelChange, overviewChange, rowChange } from "./comparison.js";
import { PROVIDER_LABELS, ProviderMark, providerColors } from "./providers.js";
import { formatMetric, formatPeriod, UsageChart } from "./UsageChart.js";
import { TABULAR } from "./scale.js";
import { ChangeNote, HoverRow, Section, Segmented, TextLink, textStyles } from "./ui.js";

interface OverviewProps {
  readonly theme: PluginTheme;
  readonly compact: boolean;
  readonly overview: Overview;
  readonly metric: UsageMetric;
  readonly resolution: UsageResolution;
  readonly notices: readonly string[];
  /** Opens the custom price editor, with `model` filled in when given. */
  readonly onSetPrice?: (model?: string) => void;
  /** Whether a provider or model is among the values the screen filter keeps. */
  readonly isKept?: (dimension: RowDimension, value: string) => boolean;
  /** A tapped provider or model row narrows the screen filter to it, or takes it out again. */
  readonly onToggle?: (dimension: RowDimension, value: string) => void;
  /** The window before under the same filter; absent until every machine has answered for it. */
  readonly comparison?: Comparison;
  /** Why there is no comparison: a machine keeps too little history. Shown where the change goes. */
  readonly historyNote?: string;
  readonly onOpenHistory?: () => void;
}

type RowDimension = "providers" | "models";

const sessionsLabel = (count: number | null) =>
  count === null ? "" : `${formatCount(count)} ${count === 1 ? "session" : "sessions"}`;

/** The change from the window before, or why there is none to show. */
function HeadlineChange({
  theme,
  overview,
  metric,
  comparison,
  historyNote,
  onOpenHistory,
}: Pick<
  OverviewProps,
  "theme" | "overview" | "metric" | "comparison" | "historyNote" | "onOpenHistory"
>) {
  if (historyNote && onOpenHistory) {
    return (
      <Pressable accessibilityRole="link" hitSlop={6} onPress={onOpenHistory}>
        <Text style={[textStyles(theme).label, { textDecorationLine: "underline" }]}>
          {historyNote}
        </Text>
      </Pressable>
    );
  }
  return (
    <ChangeNote
      theme={theme}
      long
      change={overviewChange(comparison, overview, (figures) => metricValue(figures, metric))}
    />
  );
}

function Headline({
  theme,
  overview,
  metric,
  onSetPrice,
  comparison,
  historyNote,
  onOpenHistory,
}: Pick<
  OverviewProps,
  "theme" | "overview" | "metric" | "onSetPrice" | "comparison" | "historyNote" | "onOpenHistory"
>) {
  const text = textStyles(theme);
  const [explained, setExplained] = useState(false);
  const unpricedShare = overview.records > 0 ? overview.unpricedRecords / overview.records : 0;
  return (
    <View style={{ gap: 4 }}>
      <Text
        style={{
          color: theme.colors.foreground,
          fontSize: 36,
          lineHeight: 40,
          fontWeight: "600",
          fontVariant: TABULAR,
        }}
      >
        {metric === "cost" ? formatUsd(overview.costUsd) : formatTokens(overview.totalTokens)}
      </Text>
      <HeadlineChange
        theme={theme}
        overview={overview}
        metric={metric}
        comparison={comparison}
        historyNote={historyNote}
        onOpenHistory={onOpenHistory}
      />
      <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
        <Text style={text.label}>
          {[sessionsLabel(overview.sessions), metric === "cost" ? "API estimate" : ""]
            .filter(Boolean)
            .join(" · ")}
        </Text>
        {metric === "cost" ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="About the API estimate"
            hitSlop={8}
            onPress={() => setExplained((value) => !value)}
          >
            <Icon name="Info" size={12} color={theme.colors.foregroundMuted} />
          </Pressable>
        ) : null}
      </View>
      {metric === "cost" && explained ? (
        <Text style={text.label}>
          {unpricedShare > 0
            ? `Cost at API list prices. Excludes ${formatPercent(unpricedShare)} unpriced records.`
            : "Cost at API list prices, not what your plan bills."}
        </Text>
      ) : null}
      {metric === "cost" && explained && onSetPrice ? (
        <TextLink
          theme={theme}
          label={unpricedShare > 0 ? "Set prices for unpriced models" : "Custom prices"}
          accessibilityLabel="Open custom prices"
          onPress={() => onSetPrice()}
        />
      ) : null}
    </View>
  );
}

function ProviderRows({
  theme,
  overview,
  metric,
  isKept,
  onToggle,
  comparison,
}: Pick<OverviewProps, "theme" | "overview" | "metric" | "isKept" | "onToggle" | "comparison">) {
  const text = textStyles(theme);
  const colors = providerColors(theme);
  return (
    <>
      {rankProviders(overview.providers, metric).map((entry) => (
        <HoverRow
          key={entry.provider}
          theme={theme}
          style={{
            gap: 4,
            marginHorizontal: -8,
            paddingHorizontal: 8,
            paddingVertical: 4,
            borderRadius: 6,
          }}
          accessibilityLabel={`Filter by ${PROVIDER_LABELS[entry.provider]}`}
          selected={isKept?.("providers", entry.provider)}
          onPress={onToggle && (() => onToggle("providers", entry.provider))}
        >
          <View
            style={{
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 16,
            }}
          >
            <View style={{ flexDirection: "row", alignItems: "center", gap: 8, flexShrink: 1 }}>
              <View
                style={{
                  width: 8,
                  height: 8,
                  borderRadius: 4,
                  backgroundColor: colors[entry.provider],
                }}
              />
              <ProviderMark provider={entry.provider} size={16} theme={theme} />
              <Text numberOfLines={1} style={[text.body, { flexShrink: 1 }]}>
                {PROVIDER_LABELS[entry.provider]}
                <Text
                  style={{
                    color: theme.colors.foregroundMuted,
                    fontSize: 11,
                    fontVariant: TABULAR,
                  }}
                >
                  {entry.sessions === null ? "" : `  ${sessionsLabel(entry.sessions)}`}
                </Text>
              </Text>
            </View>
            <Text style={[text.body, { fontWeight: "500", fontVariant: TABULAR }]}>
              {formatMetric(metric, metricValue(entry, metric))}
            </Text>
          </View>
          <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 8 }}>
            <Text style={text.label}>
              {metric === "cost"
                ? `${formatPercent(entry.costShare)} of cost · ${formatTokenCount(entry.totalTokens)}`
                : `${formatPercent(entry.tokenShare)} of tokens · ${formatUsd(entry.costUsd)}`}
            </Text>
            <ChangeNote
              theme={theme}
              change={rowChange(comparison, "providers", entry.provider, entry, metric)}
            />
          </View>
        </HoverRow>
      ))}
    </>
  );
}

function Totals({
  theme,
  compact,
  overview,
  comparison,
}: Pick<OverviewProps, "theme" | "compact" | "overview" | "comparison">) {
  const text = textStyles(theme);
  const metrics: readonly [string, (figures: Overview) => number, (value: number) => string][] = [
    ["Processed tokens", (figures) => figures.totalTokens, formatTokens],
    ["Cached input", (figures) => figures.cachedInputTokens, formatTokens],
    ["Uncached input", (figures) => figures.uncachedInputTokens, formatTokens],
    ["Output", (figures) => figures.outputTokens, formatTokens],
    ["Cache savings", (figures) => figures.cacheSavingsUsd, formatUsd],
  ];
  return (
    <Section theme={theme} title="Totals">
      <View style={{ flexDirection: "row", flexWrap: "wrap", rowGap: 16, paddingVertical: 4 }}>
        {metrics.map(([label, figure, format]) => (
          <View key={label} style={{ width: compact ? "50%" : "20%", paddingRight: 24, gap: 2 }}>
            <Text style={text.label}>{label}</Text>
            <Text style={text.figure}>{format(figure(overview))}</Text>
            <ChangeNote theme={theme} change={overviewChange(comparison, overview, figure)} />
          </View>
        ))}
      </View>
    </Section>
  );
}

function ShareBar({
  theme,
  title,
  segments,
  format,
}: {
  readonly theme: PluginTheme;
  readonly title: string;
  readonly segments: readonly ShareSegment[];
  readonly format: (value: number) => string;
}) {
  const text = textStyles(theme);
  const visible = segments.filter((segment) => segment.value > 0);
  const total = visible.reduce((sum, segment) => sum + segment.value, 0);
  if (total <= 0) return null;
  return (
    <Section theme={theme} title={title} gap={10}>
      <View aria-hidden style={{ flexDirection: "row", height: 8, gap: 2 }}>
        {visible.map((segment, index) => (
          <View
            key={segment.label}
            style={{
              flexGrow: segment.value,
              flexBasis: 0,
              minWidth: 4,
              backgroundColor: theme.colors.foreground,
              opacity: segment.ink,
              borderRadius: 2,
              borderTopLeftRadius: index === 0 ? 4 : 2,
              borderBottomLeftRadius: index === 0 ? 4 : 2,
              borderTopRightRadius: index === visible.length - 1 ? 4 : 2,
              borderBottomRightRadius: index === visible.length - 1 ? 4 : 2,
            }}
          />
        ))}
      </View>
      <View style={{ flexDirection: "row", flexWrap: "wrap", columnGap: 16, rowGap: 4 }}>
        {visible.map((segment) => (
          <View
            key={segment.label}
            accessibilityLabel={`${segment.label} ${format(segment.value)}, ${formatPercent(segment.value / total)}`}
            style={{ flexDirection: "row", alignItems: "center", gap: 6 }}
          >
            <View
              style={{
                width: 8,
                height: 8,
                borderRadius: 2,
                backgroundColor: theme.colors.foreground,
                opacity: segment.ink,
              }}
            />
            <Text style={text.label}>{segment.label}</Text>
            <Text style={[text.label, { color: theme.colors.foreground, fontVariant: TABULAR }]}>
              {format(segment.value)}
            </Text>
          </View>
        ))}
      </View>
    </Section>
  );
}

const COLUMN = { index: 32, cost: 104, share: 80, tokens: 80, provider: 104 } as const;

function headerCell(
  theme: PluginTheme,
  width: number | undefined,
  align: "left" | "right",
): TextStyle {
  return { ...textStyles(theme).label, width, textAlign: align, paddingVertical: 8 };
}

function UnpricedTokens({
  theme,
  tokens,
}: {
  readonly theme: PluginTheme;
  readonly tokens: number;
}) {
  if (tokens <= 0) return null;
  const verb = Math.round(tokens) === 1 ? "has" : "have";
  return (
    <Text style={textStyles(theme).label}>
      {`${formatTokenCount(tokens)} ${verb} no known price`}
    </Text>
  );
}

function ModelTable({
  theme,
  compact,
  overview,
  metric,
  onSetPrice,
  isKept,
  onToggle,
  comparison,
}: Pick<
  OverviewProps,
  "theme" | "compact" | "overview" | "metric" | "onSetPrice" | "isKept" | "onToggle" | "comparison"
>) {
  const text = textStyles(theme);
  const colors = providerColors(theme);
  const models = sortModels(overview.models, metric);
  const peak = models.reduce((max, model) => Math.max(max, metricValue(model, metric)), 0);
  const figure = (width: number, color = theme.colors.foregroundMuted): TextStyle => ({
    ...text.body,
    width,
    textAlign: "right",
    color,
    fontVariant: TABULAR,
  });
  return (
    <View>
      <View
        style={{
          flexDirection: "row",
          alignItems: "center",
          borderBottomWidth: 1,
          borderBottomColor: theme.colors.border,
          paddingHorizontal: 8,
        }}
      >
        <Text style={headerCell(theme, COLUMN.index, "left")}>#</Text>
        <Text style={{ ...headerCell(theme, undefined, "left"), flex: 1 }}>Model</Text>
        <Text style={headerCell(theme, COLUMN.cost, "right")}>Cost</Text>
        {compact ? null : <Text style={headerCell(theme, COLUMN.share, "right")}>Share</Text>}
        <Text style={headerCell(theme, COLUMN.tokens, "right")}>Tokens</Text>
      </View>
      {models.length === 0 ? (
        <Text style={[text.muted, { textAlign: "center", paddingVertical: 24 }]}>
          No activity in this window.
        </Text>
      ) : (
        models.map((model, index) => {
          const value = metricValue(model, metric);
          const share =
            metric === "tokens" ? model.tokenShare : model.unpriced ? null : model.costShare;
          return (
            <HoverRow
              key={`${model.provider}:${model.model}`}
              theme={theme}
              accessibilityLabel={`Filter by ${model.model}`}
              selected={isKept?.("models", model.model)}
              onPress={onToggle && (() => onToggle("models", model.model))}
              style={{
                flexDirection: "row",
                alignItems: "center",
                paddingHorizontal: 8,
                paddingVertical: 10,
                borderBottomWidth: 1,
                borderBottomColor: theme.colors.border,
              }}
            >
              <Text style={[text.label, { width: COLUMN.index, fontVariant: TABULAR }]}>
                {index + 1}
              </Text>
              <View style={{ flex: 1, minWidth: 0 }}>
                <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                  <ProviderMark provider={model.provider} size={14} theme={theme} />
                  <Text numberOfLines={1} style={[text.body, { flexShrink: 1 }]}>
                    {model.model}
                  </Text>
                  {model.unpriced && onSetPrice ? (
                    <TextLink
                      theme={theme}
                      label="Set price"
                      accessibilityLabel={`Set price for ${model.model}`}
                      onPress={() => onSetPrice(model.model)}
                    />
                  ) : null}
                </View>
                <UnpricedTokens theme={theme} tokens={model.unpricedTokens} />
                <ChangeNote theme={theme} change={modelChange(comparison, model, metric)} />
                {value > 0 && peak > 0 ? (
                  <View
                    aria-hidden
                    style={{ marginTop: 6, height: 2, maxWidth: 192, width: "100%" }}
                  >
                    <View
                      style={{
                        height: 2,
                        borderRadius: 1,
                        minWidth: 8,
                        width: `${(value / peak) * 100}%`,
                        backgroundColor: colors[model.provider],
                      }}
                    />
                  </View>
                ) : null}
              </View>
              <Text
                style={figure(
                  COLUMN.cost,
                  model.unpriced ? theme.colors.foregroundMuted : theme.colors.foreground,
                )}
              >
                {model.unpriced ? "Unpriced" : formatUsd(model.costUsd)}
              </Text>
              {compact ? null : (
                <Text style={figure(COLUMN.share)}>
                  {share === null ? "" : formatPercent(share)}
                </Text>
              )}
              <Text style={figure(COLUMN.tokens)}>{formatTokens(model.totalTokens)}</Text>
            </HoverRow>
          );
        })
      )}
    </View>
  );
}

function PeriodTable({
  theme,
  overview,
  resolution,
}: Pick<OverviewProps, "theme" | "overview" | "resolution">) {
  const text = textStyles(theme);
  const rows = breakdownPeriods(overview.periods);
  const windowPeriods = overview.periods.map((entry) => entry.period);
  const providers = overview.providers.map((entry) => entry.provider);
  const cell = (width: number, color = theme.colors.foregroundMuted): TextStyle => ({
    ...text.body,
    width,
    textAlign: "right",
    color,
    fontVariant: TABULAR,
  });
  const firstColumn = { minWidth: 120, flexGrow: 1 } as const;
  return (
    <ScrollView horizontal contentContainerStyle={{ flexGrow: 1 }} style={{ flexGrow: 0 }}>
      <View style={{ flexGrow: 1 }}>
        <View
          style={{
            flexDirection: "row",
            borderBottomWidth: 1,
            borderBottomColor: theme.colors.border,
            paddingHorizontal: 8,
          }}
        >
          <Text style={{ ...headerCell(theme, undefined, "left"), ...firstColumn }}>
            {resolution === "hour" ? "Hour" : "Day"}
          </Text>
          {providers.map((provider) => (
            <Text
              key={provider}
              numberOfLines={1}
              style={headerCell(theme, COLUMN.provider, "right")}
            >
              {PROVIDER_LABELS[provider]}
            </Text>
          ))}
          <Text style={headerCell(theme, COLUMN.cost, "right")}>Total</Text>
          <Text style={headerCell(theme, COLUMN.tokens, "right")}>Tokens</Text>
        </View>
        {rows.length === 0 ? (
          <Text style={[text.muted, { textAlign: "center", paddingVertical: 24 }]}>
            No activity in this window.
          </Text>
        ) : (
          rows.map((row) => (
            <HoverRow
              key={row.period}
              theme={theme}
              style={{
                flexDirection: "row",
                paddingHorizontal: 8,
                paddingVertical: 8,
                borderBottomWidth: 1,
                borderBottomColor: theme.colors.border,
              }}
            >
              <Text style={[text.body, firstColumn]}>
                {formatPeriod(resolution, row.period, windowPeriods)}
              </Text>
              {providers.map((provider) => (
                <Text key={provider} style={cell(COLUMN.provider)}>
                  {formatUsd(row.byProvider[provider]?.costUsd ?? 0)}
                </Text>
              ))}
              <Text style={cell(COLUMN.cost, theme.colors.foreground)}>
                {formatUsd(row.costUsd)}
              </Text>
              <Text style={cell(COLUMN.tokens)}>{formatTokens(row.totalTokens)}</Text>
            </HoverRow>
          ))
        )}
      </View>
    </ScrollView>
  );
}

function Breakdown(props: OverviewProps) {
  const [mode, setMode] = useState<"model" | "time">("model");
  return (
    <Section
      theme={props.theme}
      title="Breakdown"
      gap={12}
      aside={
        <Segmented
          theme={props.theme}
          label="Usage breakdown"
          value={mode}
          onChange={setMode}
          options={[
            { value: "model", label: "Model" },
            { value: "time", label: props.resolution === "hour" ? "Hour" : "Day" },
          ]}
        />
      }
    >
      {mode === "model" ? <ModelTable {...props} /> : <PeriodTable {...props} />}
    </Section>
  );
}

export function UsageOverview(props: OverviewProps) {
  const { theme, compact, overview, metric, resolution } = props;
  const text = textStyles(theme);
  const chartTitle = `${resolution === "hour" ? "Hourly" : "Daily"} ${metric === "tokens" ? "processed tokens" : "cost"}`;
  return (
    <View style={{ gap: 24 }}>
      {props.notices.map((notice) => (
        <Text key={notice} style={text.muted}>
          {notice}
        </Text>
      ))}
      <View style={{ flexDirection: compact ? "column" : "row", gap: 24 }}>
        <View style={{ width: compact ? "100%" : 288, gap: 20 }}>
          <Headline {...props} />
          <ProviderRows {...props} />
        </View>
        <View style={{ flex: compact ? undefined : 1, minWidth: 0, gap: 12 }}>
          <Text accessibilityRole="header" style={text.sectionTitle}>
            {chartTitle}
          </Text>
          <UsageChart
            theme={theme}
            periods={overview.periods}
            providers={overview.providers.map((entry) => entry.provider)}
            metric={metric}
            resolution={resolution}
          />
        </View>
      </View>
      <Totals {...props} />
      {overview.totalTokens > 0 ? (
        <View style={{ width: compact ? "100%" : "50%", paddingRight: compact ? 0 : 24 }}>
          {metric === "tokens" ? (
            <ShareBar
              theme={theme}
              title="Tokens by type"
              segments={tokenTypeSegments(overview)}
              format={formatTokens}
            />
          ) : (
            <ShareBar
              theme={theme}
              title="Cost by type"
              segments={costTypeSegments(overview.categoryCost)}
              format={formatUsd}
            />
          )}
        </View>
      ) : null}
      <Breakdown {...props} />
    </View>
  );
}
