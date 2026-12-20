import type { PluginTheme } from "@getpaseo/plugin";
import { type PluginSidebarItemProps, usePaseo, useSettings } from "@getpaseo/plugin/client";
import { SidebarRow } from "@getpaseo/plugin/client/ui";
import { skipToken, useQuery } from "@tanstack/react-query";
import { Fragment, memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { type LayoutChangeEvent, Pressable, Text, View, type ViewStyle } from "react-native";
import type { listAntigravityLoginLimits } from "../shared/antigravityLimits.js";
import type { listClaudeLoginLimits } from "../shared/claudeLimits.js";
import type { RpcOutput } from "@getpaseo/plugin";
import { ALL_PROVIDERS } from "./aggregate.js";
import { parseRgb, withAlpha } from "./glass.js";
import { limitsModel } from "./limitCards.js";
import { type LimitsReading, limitsReader } from "./limitsReader.js";
import { ProviderMark } from "./providers.js";
import {
  chooseSidebarLayout,
  METER_GAP,
  MIN_METER_WIDTH,
  sidebarAccessibilityLabel,
  sidebarMeasureKey,
  sidebarSources,
  type SidebarSource,
  type SidebarSummaryLayout,
} from "./sidebarSummary.js";
import { KEEP_MS } from "./useMachineUsage.js";
import { storedPreferences, USAGE_PREFERENCES } from "./usagePreferences.js";

export const USAGE_SCREEN_ID = "usage";

const TITLE = "Token Tally";
/** How often the footer re-reads the reports Paseo already keeps on the host. */
const POLL_MS = 60_000;
const EMPTY_SOURCES: readonly SidebarSource[] = [];

type ClaudeLogins = RpcOutput<typeof listClaudeLoginLimits>;
type AntigravityLogins = RpcOutput<typeof listAntigravityLoginLimits>;

/**
 * Plan limits for the footer. Paseo's reports are read here; the Claude and Antigravity logins
 * this plugin reads itself call provider APIs, so the footer only shows the copies the Usage
 * screen last fetched, under the same query keys.
 */
function useSidebarSources(): readonly SidebarSource[] {
  const readLimits = limitsReader(usePaseo());
  const limits = useQuery<LimitsReading>({
    queryKey: ["usage-reports"],
    queryFn: readLimits ?? skipToken,
    staleTime: POLL_MS,
    gcTime: KEEP_MS,
    refetchInterval: POLL_MS,
  });
  const logins = useQuery<ClaudeLogins>({ queryKey: ["claude-logins"], queryFn: skipToken });
  const antigravityLogins = useQuery<AntigravityLogins>({
    queryKey: ["antigravity-logins"],
    queryFn: skipToken,
  });
  const settings = useSettings(USAGE_PREFERENCES);
  const mode = storedPreferences(settings)?.limitDisplayMode ?? "remaining";
  return useMemo(() => {
    if (!limits.data) return EMPTY_SOURCES;
    const model = limitsModel(
      limits.data.providers,
      ALL_PROVIDERS,
      limits.dataUpdatedAt || limits.data.now,
      undefined,
      logins.data?.accounts,
      antigravityLogins.data?.accounts,
    );
    return sidebarSources(model.pools, mode);
  }, [limits.data, limits.dataUpdatedAt, logins.data, antigravityLogins.data, mode]);
}

/** Paseo's quiet meter: one surface step for the track, the next for the fill. */
function meterColors(theme: PluginTheme) {
  const { foreground, surface2, foregroundMuted } = theme.colors;
  if (!parseRgb(foreground)) return { track: surface2, fill: foregroundMuted };
  return { track: withAlpha(foreground, 0.1), fill: withAlpha(foreground, 0.3) };
}

const Meter = memo(function Meter({
  percent,
  track,
  fill,
}: {
  readonly percent: number;
  readonly track: string;
  readonly fill: string;
}) {
  const width = `${Math.max(0, Math.min(100, percent))}%` as const;
  return (
    <View style={{ height: 6, borderRadius: 3, backgroundColor: track, overflow: "hidden" }}>
      <View style={{ height: "100%", width, borderRadius: 9999, backgroundColor: fill }} />
    </View>
  );
});

function shownLabel(layout: SidebarSummaryLayout, shortLabel: string): string {
  return layout === "meters" || layout === "labels" ? shortLabel : "";
}

/** Paseo's `spacing[1.5]`, `[2]` and `[3]`. */
const ICON_GAP = 6;
const VALUE_GAP = 8;
const SOURCE_GAP = 12;

const SummaryLine = memo(function SummaryLine({
  theme,
  sources,
  layout,
}: {
  readonly theme: PluginTheme;
  readonly sources: readonly SidebarSource[];
  readonly layout: SidebarSummaryLayout;
}) {
  const wrapped = layout === "wrapped";
  const fontSize = theme.fontSize?.sm ?? 12;
  const colors = meterColors(theme);
  return (
    <>
      {sources.map((source, index) => {
        const content = (
          <>
            <View style={index === 0 || wrapped ? null : { marginLeft: SOURCE_GAP }}>
              <ProviderMark provider={source.provider} size={14} theme={theme} />
            </View>
            {source.values.map((value, position) => {
              const gap = { marginLeft: position === 0 ? ICON_GAP : VALUE_GAP };
              const label = shownLabel(layout, value.shortLabel);
              const meter = layout === "meters";
              return (
                <Fragment key={value.key}>
                  {meter ? (
                    <View
                      style={[
                        {
                          flexGrow: 1,
                          flexShrink: 1,
                          flexBasis: 0,
                          minWidth: MIN_METER_WIDTH,
                          marginRight: METER_GAP,
                        },
                        gap,
                      ]}
                    >
                      <Meter percent={value.percent} track={colors.track} fill={colors.fill} />
                    </View>
                  ) : null}
                  <Text
                    numberOfLines={1}
                    style={[
                      {
                        flexShrink: 0,
                        color: theme.colors.foreground,
                        fontSize,
                        lineHeight: 16,
                        fontVariant: ["tabular-nums"],
                      },
                      meter ? null : gap,
                    ]}
                  >
                    {value.valueText}
                    {label ? (
                      <Text style={{ color: theme.colors.foregroundMuted }}>{` ${label}`}</Text>
                    ) : null}
                  </Text>
                </Fragment>
              );
            })}
          </>
        );
        return wrapped ? (
          <View key={source.key} style={{ height: 16, flexDirection: "row", alignItems: "center" }}>
            {content}
          </View>
        ) : (
          <Fragment key={source.key}>{content}</Fragment>
        );
      })}
    </>
  );
});

interface Measured {
  readonly key: string;
  readonly width: number;
}

const layoutWidth = (event: LayoutChangeEvent) => event.nativeEvent.layout.width;

/** Measures the labels and bare-values lines off screen, as Paseo does, to pick the layout. */
function useSummaryLayout(sources: readonly SidebarSource[], fontKey: string) {
  const key = `${fontKey}:${sidebarMeasureKey(sources)}`;
  const [available, setAvailable] = useState<number | null>(null);
  const [labels, setLabels] = useState<Measured | null>(null);
  const [values, setValues] = useState<Measured | null>(null);
  const onAvailableLayout = useCallback((event: LayoutChangeEvent) => {
    const width = layoutWidth(event);
    setAvailable((current) => (current === width ? current : width));
  }, []);
  const onLabelsLayout = useCallback(
    (event: LayoutChangeEvent) => {
      const width = layoutWidth(event);
      setLabels((current) =>
        current?.key === key && current.width === width ? current : { key, width },
      );
    },
    [key],
  );
  const onValuesLayout = useCallback(
    (event: LayoutChangeEvent) => {
      const width = layoutWidth(event);
      setValues((current) =>
        current?.key === key && current.width === width ? current : { key, width },
      );
    },
    [key],
  );
  const measured = labels?.key === key && values?.key === key;
  const chosen = measured
    ? chooseSidebarLayout({
        available,
        labelsWidth: labels.width,
        valuesWidth: values.width,
        meterCount: sources.reduce((count, source) => count + source.values.length, 0),
      })
    : null;
  // New figures keep the last layout while they measure, so a poll never blanks the line.
  const last = useRef<SidebarSummaryLayout | null>(null);
  if (chosen !== null) last.current = chosen;
  const layout = chosen ?? last.current;
  return { key, measured, layout, onAvailableLayout, onLabelsLayout, onValuesLayout };
}

const MEASURE_BOX: ViewStyle = { position: "absolute", top: 0, left: 0, width: 10_000, opacity: 0 };

// As host-monitor's footer item does: wait for the pointer to rest, so passing over stays quiet.
const TOOLTIP_DELAY_MS = 500;

function NameTooltip({ theme }: { readonly theme: PluginTheme }) {
  return (
    <View
      pointerEvents="none"
      style={{
        position: "absolute",
        bottom: "100%",
        left: 8,
        marginBottom: 4,
        zIndex: 10,
        paddingHorizontal: 8,
        paddingVertical: 4,
        borderRadius: 6,
        borderWidth: 1,
        borderColor: theme.colors.border,
        backgroundColor: theme.colors.surface2,
      }}
    >
      <Text numberOfLines={1} style={{ color: theme.colors.foreground, fontSize: theme.fontSize?.sm ?? 12 }}>
        {TITLE}
      </Text>
    </View>
  );
}

function useDelayedTooltip(hovered: boolean): boolean {
  const [shown, setShown] = useState(false);
  useEffect(() => {
    if (!hovered) {
      setShown(false);
      return;
    }
    const timer = setTimeout(() => setShown(true), TOOLTIP_DELAY_MS);
    return () => clearTimeout(timer);
  }, [hovered]);
  return shown;
}
const MEASURED_LINE: ViewStyle = {
  alignSelf: "flex-start",
  flexDirection: "row",
  alignItems: "center",
};

function SidebarSummary({
  theme,
  layout: hostLayout,
  sources,
  active,
  onPress,
}: {
  readonly theme: PluginTheme;
  readonly layout: PluginSidebarItemProps["layout"];
  readonly sources: readonly SidebarSource[];
  readonly active: boolean;
  readonly onPress: () => void;
}) {
  const fontKey = String(theme.fontSize?.sm ?? "");
  const measure = useSummaryLayout(sources, fontKey);
  const wrapped = measure.layout === "wrapped";
  const touch = hostLayout.platform !== "web";
  const hover = withAlpha(theme.colors.foreground, 0.06);
  const selected = withAlpha(theme.colors.foreground, 0.1);
  const [hovered, setHovered] = useState(false);
  const hoverIn = useCallback(() => setHovered(true), []);
  const hoverOut = useCallback(() => setHovered(false), []);
  const tooltip = useDelayedTooltip(hovered);
  const press = useCallback(() => {
    setHovered(false);
    onPress();
  }, [onPress]);
  return (
    <View style={{ width: "100%" }}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={sidebarAccessibilityLabel(TITLE, sources)}
        accessibilityState={{ selected: active }}
        onPress={press}
        onHoverIn={hoverIn}
        onHoverOut={hoverOut}
        testID="token-tally-sidebar-usage"
        style={(state) => {
          const { pressed, hovered } = state as { pressed: boolean; hovered?: boolean };
          return [
            {
              width: "100%",
              flexDirection: "row",
              alignItems: "center",
              overflow: "hidden",
              minHeight: touch ? 44 : 28,
              paddingVertical: 4,
              paddingHorizontal: 8,
              borderRadius: 8,
            },
            wrapped ? { minHeight: 36 + 2 * 4 } : null,
            active || hovered ? { backgroundColor: active ? selected : hover } : null,
            pressed ? { backgroundColor: selected } : null,
          ];
        }}
      >
        <View
          onLayout={measure.onAvailableLayout}
          pointerEvents="none"
          style={
            wrapped
              ? {
                  flex: 1,
                  minWidth: 0,
                  minHeight: 36,
                  maxHeight: 36,
                  flexDirection: "row",
                  flexWrap: "wrap",
                  alignItems: "center",
                  columnGap: SOURCE_GAP,
                  rowGap: 4,
                  overflow: "hidden",
                }
              : {
                  flex: 1,
                  minWidth: 0,
                  minHeight: 16,
                  flexDirection: "row",
                  alignItems: "center",
                  overflow: "hidden",
                }
          }
        >
          {measure.layout ? (
            <SummaryLine theme={theme} sources={sources} layout={measure.layout} />
          ) : null}
        </View>
        {measure.measured ? null : (
          <View
            key={measure.key}
            style={MEASURE_BOX}
            pointerEvents="none"
            aria-hidden
            accessibilityElementsHidden
            importantForAccessibility="no-hide-descendants"
          >
            <View style={MEASURED_LINE} onLayout={measure.onLabelsLayout}>
              <SummaryLine theme={theme} sources={sources} layout="labels" />
            </View>
            <View style={MEASURED_LINE} onLayout={measure.onValuesLayout}>
              <SummaryLine theme={theme} sources={sources} layout="values" />
            </View>
          </View>
        )}
      </Pressable>
      {tooltip ? <NameTooltip theme={theme} /> : null}
    </View>
  );
}

/**
 * Token Tally's footer entry. With plan limits to show, it draws them as Paseo's built-in Usage
 * summary does; otherwise it is a plain row, with a label distinct from Paseo's own Usage entry.
 */
export function UsageSidebarItem({
  currentScreen,
  openScreen,
  theme,
  layout,
}: PluginSidebarItemProps) {
  const sources = useSidebarSources();
  const active = currentScreen?.screenId === USAGE_SCREEN_ID;
  const open = useCallback(() => openScreen({ screenId: USAGE_SCREEN_ID }), [openScreen]);
  if (sources.length === 0) {
    return <SidebarRow icon="ChartArea" label={TITLE} active={active} onPress={open} />;
  }
  return (
    <SidebarSummary
      theme={theme}
      layout={layout}
      sources={sources}
      active={active}
      onPress={open}
    />
  );
}
