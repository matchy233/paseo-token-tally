import type { PluginTheme } from "@getpaseo/plugin";
import { Icon } from "@getpaseo/plugin/client/ui";
import { useEffect, useMemo, useState } from "react";
import { Platform, Pressable, Text, View } from "react-native";
import type { QuotaBarPoint, QuotaWindowSeries } from "../shared/contracts/quota.js";
import type { UsageProvider } from "../shared/contracts/usage.js";
import { PROVIDER_LABELS } from "./aggregate.js";
import { withAlpha } from "./glass.js";
import { hatchCanvasSide, hatchSvg } from "./limitBar.js";
import { ProviderMark } from "./providers.js";
import {
  formatRelativeTime,
  formatShortDate,
  formatShortDateTime,
  quotaSeriesKey,
  sortQuotaSeries,
} from "./quotaSnapshots.js";
import { SensitiveText } from "./RedactedText.js";
import { sensitiveParts } from "./redaction.js";
import { RADIUS, TABULAR, TEXT, WEIGHT } from "./scale.js";
import { Segmented, textStyles } from "./ui.js";

const PLOT_HEIGHT = 156;
const BAR_BLUE = "#2596ff";
const POINTER = Platform.OS === "web" ? ({ cursor: "pointer" } as const) : null;

export interface PlanUsageHistoryChartProps {
  readonly theme: PluginTheme;
  readonly compact: boolean;
  readonly series: readonly QuotaWindowSeries[];
  readonly visible: ReadonlySet<UsageProvider>;
  readonly days: 7 | 30;
  readonly onDaysChange?: (days: 7 | 30) => void;
  readonly now: number;
  readonly loading?: boolean;
  readonly error?: unknown;
  /** Optional `provider\0email` → 1-based profile index matching the limit cards below. */
  readonly accountProfiles?: ReadonlyMap<string, number>;
}

function resetReasonSuffix(
  reason: QuotaWindowSeries["mostRecentResetReason"],
  observed: boolean,
): string {
  if (!observed) return " (est.)";
  if (reason === "credit_redeemed") return " · credit";
  if (reason === "rebound") return " · rebound";
  return "";
}

function NowHatchColumn({
  theme,
  height,
}: {
  readonly theme: PluginTheme;
  readonly height: number;
}) {
  const width = 10;
  const side = hatchCanvasSide(width, height);
  return (
    <View
      aria-hidden
      style={{
        width,
        height,
        borderRadius: 2,
        overflow: "hidden",
        opacity: 0.35,
        flexShrink: 0,
      }}
    >
      <View style={{ position: "absolute", left: 0, top: 0, width: side, height: side }}>
        <Icon
          icon={{ svg: hatchSvg(side, height, theme.colors.foregroundMuted) }}
          size={side}
          color={theme.colors.foregroundMuted}
        />
      </View>
    </View>
  );
}

function ResetMetaBadge({
  theme,
  label,
  primary,
  secondary,
}: {
  readonly theme: PluginTheme;
  readonly label: string;
  readonly primary: string;
  readonly secondary?: string;
}) {
  const text = textStyles(theme);
  return (
    <View
      style={{
        paddingHorizontal: 10,
        paddingVertical: 6,
        borderRadius: RADIUS.md,
        borderWidth: 1,
        borderColor: theme.colors.border,
        backgroundColor: theme.colors.surface1,
        gap: 1,
      }}
    >
      <Text style={[text.label, { ...TEXT["2xs"] }]}>{label}</Text>
      <Text style={[text.body, { fontWeight: WEIGHT.medium, fontVariant: TABULAR }]}>{primary}</Text>
      {secondary ? (
        <Text style={[text.label, { ...TEXT["2xs"], fontVariant: TABULAR }]}>{secondary}</Text>
      ) : null}
    </View>
  );
}

function hasSensitiveText(text: string): boolean {
  return sensitiveParts(text).some((part) => part.sensitive);
}

/** Assigns a stable 1-based Profile number to every email-labeled account per provider. */
function buildProfileNumbers(
  ordered: readonly QuotaWindowSeries[],
  accountProfiles?: ReadonlyMap<string, number>,
): ReadonlyMap<string, number> {
  const assigned = new Map<string, number>();
  const usedByProvider = new Map<string, Set<number>>();

  const markUsed = (provider: string, num: number) => {
    let used = usedByProvider.get(provider);
    if (!used) {
      used = new Set();
      usedByProvider.set(provider, used);
    }
    used.add(num);
  };

  if (accountProfiles) {
    for (const [k, num] of accountProfiles) {
      const sep = k.indexOf("\0");
      if (sep > 0) markUsed(k.slice(0, sep), num);
    }
  }

  for (const entry of ordered) {
    const label = entry.accountLabel.trim();
    if (!label || !hasSensitiveText(label)) continue;
    const accountId = `${entry.provider}\0${entry.accountKey.trim().toLowerCase()}`;
    if (assigned.has(accountId)) continue;

    const emailPart = sensitiveParts(label)
      .find((part) => part.sensitive)
      ?.text.toLowerCase();
    const fromPool =
      accountProfiles?.get(accountId) ??
      accountProfiles?.get(`${entry.provider}\0${label.toLowerCase()}`) ??
      (emailPart ? accountProfiles?.get(`${entry.provider}\0${emailPart}`) : undefined);

    if (fromPool !== undefined) {
      assigned.set(accountId, fromPool);
      markUsed(entry.provider, fromPool);
      continue;
    }

    const used = usedByProvider.get(entry.provider);
    let next = 1;
    while (used?.has(next)) next += 1;
    assigned.set(accountId, next);
    markUsed(entry.provider, next);
  }

  return assigned;
}

function formatPillAccountSuffix(
  entry: QuotaWindowSeries,
  duplicateWindows: ReadonlySet<string>,
  profileNumbers: ReadonlyMap<string, number>,
): string {
  const groupKey = `${entry.provider}\0${entry.windowId}`;
  if (!duplicateWindows.has(groupKey)) return "";
  const label = entry.accountLabel.trim();
  if (!label || label.toLowerCase() === entry.provider) return "";
  if (hasSensitiveText(label)) {
    const num = profileNumbers.get(`${entry.provider}\0${entry.accountKey.trim().toLowerCase()}`);
    return num !== undefined ? ` · Profile ${num}` : " · Profile";
  }
  return ` · ${label}`;
}

function formatHeadlineAccountSuffix(
  entry: QuotaWindowSeries,
  duplicateWindows: ReadonlySet<string>,
  profileNumbers: ReadonlyMap<string, number>,
): string {
  const groupKey = `${entry.provider}\0${entry.windowId}`;
  if (!duplicateWindows.has(groupKey)) return "";
  const label = entry.accountLabel.trim();
  if (!label || label.toLowerCase() === entry.provider) return "";
  if (hasSensitiveText(label)) {
    const num = profileNumbers.get(`${entry.provider}\0${entry.accountKey.trim().toLowerCase()}`);
    return num !== undefined ? ` · Profile ${num} · ${label}` : ` · ${label}`;
  }
  return ` · ${label}`;
}

export function PlanUsageHistoryChart({
  theme,
  compact,
  series,
  visible,
  days,
  onDaysChange,
  now,
  loading = false,
  error,
  accountProfiles,
}: PlanUsageHistoryChartProps) {
  const ordered = useMemo(() => sortQuotaSeries(series, visible), [series, visible]);
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [hoveredIndex, setHoveredIndex] = useState<number | null>(null);

  const duplicateWindows = useMemo(() => {
    const counts = new Map<string, number>();
    for (const entry of ordered) {
      const k = `${entry.provider}\0${entry.windowId}`;
      counts.set(k, (counts.get(k) ?? 0) + 1);
    }
    const dups = new Set<string>();
    for (const [k, count] of counts) {
      if (count > 1) dups.add(k);
    }
    return dups;
  }, [ordered]);

  const profileNumbers = useMemo(
    () => buildProfileNumbers(ordered, accountProfiles),
    [ordered, accountProfiles],
  );

  const active = useMemo(() => {
    if (ordered.length === 0) return null;
    if (selectedKey !== null) {
      const found = ordered.find((entry) => quotaSeriesKey(entry) === selectedKey);
      if (found) return found;
    }
    return ordered[0]!;
  }, [ordered, selectedKey]);

  useEffect(() => {
    setHoveredIndex(null);
  }, [active, days]);

  const text = textStyles(theme);

  if (active === null) {
    const errorMessage =
      error instanceof Error ? error.message : error ? String(error) : null;
    return (
      <View
        style={{
          borderRadius: 12,
          borderWidth: 1,
          borderColor: theme.colors.border,
          backgroundColor: theme.colors.surface1,
          padding: 16,
          gap: 6,
        }}
      >
        <View
          style={{
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 10,
          }}
        >
          <Text
            style={{ color: theme.colors.foreground, ...TEXT.base, fontWeight: WEIGHT.semibold }}
          >
            Recent plan usage
          </Text>
          {onDaysChange ? (
            <Segmented
              theme={theme}
              label="Quota history window"
              value={String(days) as "7" | "30"}
              onChange={(next) => onDaysChange(next === "7" ? 7 : 30)}
              options={[
                { value: "7" as const, label: "7d" },
                { value: "30" as const, label: "30d" },
              ]}
            />
          ) : null}
        </View>
        {loading ? (
          <Text style={text.label}>Loading plan usage history…</Text>
        ) : errorMessage ? (
          <Text style={[text.label, { color: theme.colors.statusDanger }]}>
            Unable to load plan usage history: {errorMessage}
          </Text>
        ) : (
          <Text style={text.label}>
            How your activity draws down your allowance. History builds as you open Limits or use
            Codex locally.
          </Text>
        )}
      </View>
    );
  }

  const bars = active.bars;
  const hoveredBar: QuotaBarPoint | null =
    hoveredIndex !== null && hoveredIndex >= 0 && hoveredIndex < bars.length
      ? bars[hoveredIndex]!
      : null;

  const firstStartMs = bars[0]?.bucketStartMs ?? now - days * 86_400_000;
  const midStartMs =
    bars[Math.floor(bars.length / 2)]?.bucketStartMs ?? now - (days / 2) * 86_400_000;
  const headlinePct =
    hoveredBar !== null
      ? hoveredBar.remainingPct !== null
        ? Math.round(hoveredBar.remainingPct)
        : null
      : active.currentRemainingPct !== null
        ? Math.round(active.currentRemainingPct)
        : null;

  const headlineSub = hoveredBar
    ? `${formatShortDateTime(hoveredBar.bucketStartMs)} – ${formatShortDateTime(hoveredBar.bucketEndMs)}${
        hoveredBar.remainingPct === null ? " · No data" : hoveredBar.hasReset ? " · Reset" : ""
      }`
    : active.historyThroughMs !== null
      ? `History through ${formatShortDateTime(active.historyThroughMs)}`
      : "No snapshots yet";

  const resetIndices: number[] = [];
  for (let i = 0; i < bars.length; i += 1) {
    if (bars[i]!.hasReset) resetIndices.push(i);
  }

  const activeAccountSuffix = formatHeadlineAccountSuffix(active, duplicateWindows, profileNumbers);
  const hasFutureNextReset = active.nextResetAtMs !== null && active.nextResetAtMs > now;

  return (
    <View
      style={{
        borderRadius: 12,
        borderWidth: 1,
        borderColor: theme.colors.border,
        backgroundColor: theme.colors.surface1,
        padding: 16,
        gap: 14,
      }}
    >
      {/* Card Header */}
      <View
        style={{
          flexDirection: "row",
          flexWrap: "wrap",
          alignItems: "flex-start",
          justifyContent: "space-between",
          gap: 10,
        }}
      >
        <View style={{ gap: 2, flexShrink: 1 }}>
          <Text
            style={{ color: theme.colors.foreground, ...TEXT.base, fontWeight: WEIGHT.semibold }}
          >
            Recent plan usage
          </Text>
          <Text style={text.label}>How your activity draws down your allowance</Text>
        </View>
        {onDaysChange ? (
          <Segmented
            theme={theme}
            label="Quota history window"
            value={String(days) as "7" | "30"}
            onChange={(next) => onDaysChange(next === "7" ? 7 : 30)}
            options={[
              { value: "7" as const, label: "7d" },
              { value: "30" as const, label: "30d" },
            ]}
          />
        ) : null}
      </View>

      {/* Series Selector Pills */}
      {ordered.length > 1 ? (
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
          {ordered.map((entry) => {
            const key = quotaSeriesKey(entry);
            const selected = key === quotaSeriesKey(active);
            const suffix = formatPillAccountSuffix(entry, duplicateWindows, profileNumbers);
            return (
              <Pressable
                key={key}
                accessibilityRole="button"
                accessibilityState={{ selected }}
                onPress={() => setSelectedKey(key)}
                style={[
                  POINTER,
                  {
                    flexDirection: "row",
                    alignItems: "center",
                    gap: 6,
                    paddingHorizontal: 10,
                    paddingVertical: 5,
                    borderRadius: RADIUS.full,
                    borderWidth: 1,
                    borderColor: selected ? theme.colors.accent : theme.colors.border,
                    backgroundColor: selected
                      ? withAlpha(theme.colors.accent, 0.1)
                      : "transparent",
                  },
                ]}
              >
                <ProviderMark provider={entry.provider} size={13} theme={theme} />
                <Text
                  style={[
                    text.label,
                    {
                      color: selected ? theme.colors.foreground : theme.colors.foregroundMuted,
                      fontWeight: WEIGHT.medium,
                    },
                  ]}
                >
                  {`${PROVIDER_LABELS[entry.provider]} · ${entry.windowLabel}${suffix}`}
                </Text>
              </Pressable>
            );
          })}
        </View>
      ) : null}

      {/* Inner surface0 chart panel */}
      <View
        style={{
          borderRadius: 8,
          borderWidth: 1,
          borderColor: theme.colors.border,
          backgroundColor: theme.colors.surface0,
          padding: 16,
          gap: 14,
        }}
      >
        {/* Headline % + Reset Badges */}
        <View
          style={{
            flexDirection: compact ? "column" : "row",
            alignItems: "flex-start",
            justifyContent: "space-between",
            gap: 12,
          }}
        >
          <View style={{ gap: 2 }}>
            <View style={{ flexDirection: "row", alignItems: "baseline", gap: 8, flexWrap: "wrap" }}>
              <Text
                style={{
                  color: theme.colors.foreground,
                  ...TEXT["4xl"],
                  fontWeight: WEIGHT.semibold,
                  fontVariant: TABULAR,
                }}
              >
                {headlinePct === null ? "—" : `${headlinePct}%`}
              </Text>
              <Text style={text.label}>
                <SensitiveText
                  text={`${PROVIDER_LABELS[active.provider]} · ${active.windowLabel}${activeAccountSuffix}${
                    active.planLabel ? ` (${active.planLabel})` : ""
                  }`}
                />
              </Text>
            </View>
            <Text style={text.label}>{headlineSub}</Text>
          </View>

          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
            <ResetMetaBadge
              theme={theme}
              label="Most recent reset"
              primary={
                active.mostRecentResetAtMs !== null
                  ? formatShortDateTime(active.mostRecentResetAtMs)
                  : "Not observed yet"
              }
              secondary={
                active.mostRecentResetAtMs !== null
                  ? `${formatRelativeTime(active.mostRecentResetAtMs, now)}${resetReasonSuffix(
                      active.mostRecentResetReason,
                      active.mostRecentResetObserved,
                    )}`
                  : undefined
              }
            />
            {hasFutureNextReset ? (
              <ResetMetaBadge
                theme={theme}
                label="Next reset"
                primary={formatRelativeTime(active.nextResetAtMs!, now)}
                secondary={formatShortDateTime(active.nextResetAtMs!)}
              />
            ) : null}
          </View>
        </View>

        {/* Chart Area: Reset header + Bars + Right Y-Axis */}
        <View style={{ gap: 6 }}>
          {/* Reset label strip above top gridline */}
          <View style={{ flexDirection: "row", alignItems: "flex-end", height: 18 }}>
            <View style={{ flex: 1, flexDirection: "row", position: "relative", height: 18 }}>
              {resetIndices.map((idx, orderIdx) => {
                if (orderIdx > 0 && idx - resetIndices[orderIdx - 1]! < 5) return null;
                const leftPct = (idx / Math.max(1, bars.length)) * 100;
                return (
                  <Text
                    key={`reset-label-${idx}`}
                    style={[
                      text.label,
                      {
                        position: "absolute",
                        left: `${Math.min(88, Math.max(0, leftPct))}%`,
                        bottom: 0,
                        ...TEXT["2xs"],
                      },
                    ]}
                  >
                    Reset
                  </Text>
                );
              })}
            </View>
            <View style={{ width: 42 }} />
          </View>

          {/* Plot + Right Axis */}
          <View style={{ flexDirection: "row", alignItems: "stretch" }}>
            <View
              style={{
                flex: 1,
                height: PLOT_HEIGHT,
                position: "relative",
                flexDirection: "row",
                alignItems: "flex-end",
                gap: bars.length > 48 ? 2 : 3,
              }}
            >
              {[0, 0.5, 1].map((pos) => (
                <View
                  key={`grid-${pos}`}
                  pointerEvents="none"
                  style={{
                    position: "absolute",
                    left: 0,
                    right: 0,
                    top: pos === 1 ? PLOT_HEIGHT - 1 : Math.round(pos * PLOT_HEIGHT),
                    height: 1,
                    backgroundColor: theme.colors.border,
                    opacity: pos === 1 ? 0.8 : 0.45,
                  }}
                />
              ))}

              {bars.map((bar, index) => {
                const pct = bar.remainingPct;
                const barHeight =
                  pct === null
                    ? 0
                    : pct <= 0
                      ? 2
                      : Math.max(3, Math.round((pct / 100) * PLOT_HEIGHT));
                const isHovered = hoveredIndex === index;
                return (
                  <Pressable
                    key={bar.bucketStartMs}
                    accessibilityRole="button"
                    accessibilityLabel={
                      pct === null
                        ? `${formatShortDateTime(bar.bucketStartMs)}: no data`
                        : `${formatShortDateTime(bar.bucketStartMs)}: ${Math.round(pct)}% remaining${
                            bar.hasReset ? ", reset" : ""
                          }`
                    }
                    onHoverIn={() => setHoveredIndex(index)}
                    onHoverOut={() => setHoveredIndex((curr) => (curr === index ? null : curr))}
                    onPress={() => setHoveredIndex((curr) => (curr === index ? null : index))}
                    style={[
                      POINTER,
                      {
                        flex: 1,
                        height: PLOT_HEIGHT,
                        justifyContent: "flex-end",
                        alignItems: "center",
                        position: "relative",
                      },
                    ]}
                  >
                    {bar.hasReset ? (
                      <View
                        pointerEvents="none"
                        style={{
                          position: "absolute",
                          left: 0,
                          top: -4,
                          bottom: 0,
                          width: 0,
                          borderLeftWidth: 1,
                          borderStyle: "dashed",
                          borderColor: theme.colors.foregroundMuted,
                        }}
                      />
                    ) : null}
                    {pct !== null ? (
                      <View
                        style={{
                          width: "100%",
                          height: barHeight,
                          borderTopLeftRadius: 3,
                          borderTopRightRadius: 3,
                          backgroundColor: BAR_BLUE,
                          opacity: hoveredIndex === null || isHovered ? 1 : 0.65,
                        }}
                      />
                    ) : null}
                  </Pressable>
                );
              })}

              <NowHatchColumn theme={theme} height={PLOT_HEIGHT} />
            </View>

            <View
              style={{
                width: 42,
                height: PLOT_HEIGHT,
                justifyContent: "space-between",
                alignItems: "flex-end",
                paddingLeft: 8,
              }}
            >
              <Text style={[text.label, { ...TEXT["2xs"], fontVariant: TABULAR }]}>100%</Text>
              <Text style={[text.label, { ...TEXT["2xs"], fontVariant: TABULAR }]}>50%</Text>
              <Text style={[text.label, { ...TEXT["2xs"], fontVariant: TABULAR }]}>0%</Text>
            </View>
          </View>

          <View style={{ flexDirection: "row", alignItems: "center" }}>
            <View
              style={{
                flex: 1,
                flexDirection: "row",
                alignItems: "center",
                justifyContent: "space-between",
              }}
            >
              <Text style={[text.label, { ...TEXT["2xs"] }]}>{formatShortDate(firstStartMs)}</Text>
              <Text style={[text.label, { ...TEXT["2xs"] }]}>{formatShortDate(midStartMs)}</Text>
              <Text style={[text.label, { ...TEXT["2xs"] }]}>Now</Text>
            </View>
            <View style={{ width: 42 }} />
          </View>
        </View>
      </View>
    </View>
  );
}
