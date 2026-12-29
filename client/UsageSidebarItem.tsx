import type { PluginTheme } from "@getpaseo/plugin";
import { type PluginSidebarItemProps, usePaseo, useSettings } from "@getpaseo/plugin/client";
import { SidebarRow } from "@getpaseo/plugin/client/ui";
import { skipToken, useQuery, useQueryClient } from "@tanstack/react-query";
import { Fragment, memo, type ReactNode, useCallback, useEffect, useMemo, useState } from "react";
import { type LayoutChangeEvent, Pressable, Text, useWindowDimensions, View, type ViewStyle } from "react-native";
import type { listAntigravityLoginLimits } from "../shared/antigravityLimits.js";
import type { listClaudeLoginLimits } from "../shared/claudeLimits.js";
import type { RpcOutput } from "@getpaseo/plugin";
import { DELAY_MS, GAP, ICON, RADIUS, roles, space, TABULAR, TEXT } from "./scale.js";
import { ALL_QUOTA_PROVIDERS } from "./aggregate.js";
import { parseRgb, withAlpha } from "./glass.js";
import { limitsModel } from "./limitCards.js";
import {
  type LimitsReading,
  limitsReader,
  readUsageReports,
  USAGE_REPORTS_KEY,
} from "./limitsReader.js";
import { ProviderMark } from "./providers.js";
import {
  sidebarAccessibilityLabel,
  sidebarMeasureKey,
  sidebarSources,
  type SidebarSource,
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
function useSidebarSources() {
  const readLimits = limitsReader(usePaseo());
  const queryClient = useQueryClient();
  const limits = useQuery<LimitsReading>({
    queryKey: USAGE_REPORTS_KEY,
    queryFn: readLimits ? () => readUsageReports(queryClient, readLimits) : skipToken,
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
  const sources = useMemo(() => {
    if (!limits.data) return EMPTY_SOURCES;
    const model = limitsModel(
      limits.data.providers,
      ALL_QUOTA_PROVIDERS,
      limits.dataUpdatedAt || limits.data.now,
      undefined,
      logins.data?.accounts,
      antigravityLogins.data?.accounts,
    );
    return sidebarSources(model.pools, mode);
  }, [limits.data, limits.dataUpdatedAt, logins.data, antigravityLogins.data, mode]);
  return { sources, caption: mode === "used" ? "Used" : null };
}

const PROVIDER_ICON_SIZE = ICON["3.5"];
const METER_WIDTH = 24;
const LINE_GAPS = {
  regular: { withinSource: GAP.inline, betweenSources: GAP.related },
  compact: { withinSource: GAP.inline, betweenSources: GAP.inline },
};
type LineSpacing = keyof typeof LINE_GAPS;

function SummaryText({
  theme,
  muted = false,
  children,
}: {
  readonly theme: PluginTheme;
  readonly muted?: boolean;
  readonly children: ReactNode;
}) {
  const role = roles(theme);
  const fontSize = theme.fontSize?.sm ?? TEXT.xs.fontSize;
  return (
    <Text
      numberOfLines={1}
      style={{
        color: muted ? role.muted : role.foreground,
        fontSize,
        lineHeight: Math.ceil(fontSize * 4 / 3),
        fontVariant: TABULAR,
        flexShrink: 0,
      }}
    >
      {children}
    </Text>
  );
}

const SummaryLine = memo(function SummaryLine({
  theme,
  sources,
  caption,
  meterWidth = 0,
  spacing = "regular",
}: {
  readonly theme: PluginTheme;
  readonly sources: readonly SidebarSource[];
  readonly caption: string | null;
  readonly meterWidth?: number;
  readonly spacing?: LineSpacing;
}) {
  const gaps = LINE_GAPS[spacing];
  const { foreground, muted: foregroundMuted, border } = roles(theme);
  const meterColors = parseRgb(foreground)
    ? { track: withAlpha(foreground, 0.12), fill: withAlpha(foreground, 0.45) }
    : { track: border, fill: foregroundMuted };
  return (
    <>
      {caption ? <SummaryText theme={theme} muted>{caption}</SummaryText> : null}
      {sources.map((source, index) => (
        <View
          key={source.key}
          style={[
            { flexDirection: "row", alignItems: "center", flexShrink: 0, columnGap: gaps.withinSource },
            index > 0 || caption
              ? {
                  marginLeft: gaps.betweenSources,
                  paddingLeft: gaps.betweenSources,
                  borderLeftWidth: 1,
                  borderLeftColor: roles(theme).border,
                }
              : null,
          ]}
        >
          <ProviderMark provider={source.provider} size={PROVIDER_ICON_SIZE} theme={theme} />
          {source.values.map((value, index) => (
            <Fragment key={value.shortLabel}>
              {index > 0 ? <SummaryText theme={theme} muted>·</SummaryText> : null}
              {value.shortLabel ? (
                <SummaryText theme={theme} muted>{value.shortLabel === "wk" ? "Wk" : value.shortLabel}</SummaryText>
              ) : null}
              {meterWidth > 0 ? (
                <View
                  aria-hidden
                  accessibilityElementsHidden
                  importantForAccessibility="no-hide-descendants"
                  testID="token-tally-quota-meter"
                  style={{
                    width: meterWidth,
                    height: 5,
                    borderRadius: 3,
                    backgroundColor: meterColors.track,
                    overflow: "hidden",
                  }}
                >
                  <View style={{ width: value.valueText, height: "100%", borderRadius: 3, backgroundColor: meterColors.fill }} />
                </View>
              ) : null}
              <SummaryText theme={theme}>{value.valueText}</SummaryText>
            </Fragment>
          ))}
        </View>
      ))}
    </>
  );
});

function SummaryGrid({
  theme,
  sources,
  caption,
  available,
  fontScale,
}: {
  readonly theme: PluginTheme;
  readonly sources: readonly SidebarSource[];
  readonly caption: string | null;
  readonly available: number;
  readonly fontScale: number;
}) {
  const scale = Math.max(1, ((theme.fontSize?.sm ?? TEXT.xs.fontSize) / 12) * fontScale);
  const periodWidth = Math.max(18, ...sources.flatMap((source) =>
    source.values.map((value) => (value.shortLabel || "Other").length * 7),
  ));
  const labelRoom = Math.ceil((periodWidth + (caption ? 30 : 0)) * scale);
  const columnRoom = Math.ceil(30 * scale) + PROVIDER_ICON_SIZE + 2 * GAP.inline;
  const remaining = available - labelRoom;
  const capacity = Math.max(1, Math.floor(remaining / columnRoom));
  const columns = Math.ceil(sources.length / Math.ceil(sources.length / capacity));
  const groups: SidebarSource[][] = [];
  for (let start = 0; start < sources.length; start += columns) {
    groups.push(sources.slice(start, start + columns));
  }
  return (
    <View style={{ flex: 1, rowGap: GAP.inline }}>
      {groups.map((group) => (
        <SummaryGridGroup
          key={group[0]?.key}
          theme={theme}
          sources={group}
          caption={caption}
          maxColumnWidth={columnRoom + GAP.inline}
        />
      ))}
    </View>
  );
}

function SummaryGridGroup({
  theme,
  sources,
  caption,
  maxColumnWidth,
}: {
  readonly theme: PluginTheme;
  readonly sources: readonly SidebarSource[];
  readonly caption: string | null;
  readonly maxColumnWidth: number;
}) {
  const rowOrder = (label: string) => label === "wk" ? 1 : label === "mo" || label === "API" || label === "" ? 2 : 0;
  const labels = [...new Set(sources.flatMap((source) => source.values.map((value) => value.shortLabel)))];
  labels.sort((a, b) => rowOrder(a) - rowOrder(b));
  return (
    <View style={{ flexDirection: "row", alignItems: "center", columnGap: GAP.inline }}>
      <View style={{ flexDirection: "row", alignItems: "center", columnGap: GAP.inline }}>
        {caption ? <SummaryText theme={theme} muted>{caption}</SummaryText> : null}
        <View style={{ alignItems: "flex-end" }}>
          {labels.map((label) => (
            <SummaryText key={label} theme={theme} muted>
              {label === "wk" ? "Wk" : label || "Other"}
            </SummaryText>
          ))}
        </View>
      </View>
      {sources.map((source) => (
        <View
          key={source.key}
          style={{
            flex: 1,
            maxWidth: maxColumnWidth,
            flexDirection: "row",
            alignItems: "center",
            columnGap: GAP.inline,
          }}
        >
          <ProviderMark provider={source.provider} size={PROVIDER_ICON_SIZE} theme={theme} />
          <View style={{ alignItems: "flex-end" }}>
            {labels.map((label) => (
              <SummaryText key={label} theme={theme}>
                {source.values.find((value) => value.shortLabel === label)?.valueText ?? "—"}
              </SummaryText>
            ))}
          </View>
        </View>
      ))}
    </View>
  );
}

interface Measured {
  readonly key: string;
  readonly width: number;
}

const layoutWidth = (event: LayoutChangeEvent) => event.nativeEvent.layout.width;

function useLabelWidth(key: string) {
  const [labels, setLabels] = useState<Measured | null>(null);
  const onLayout = useCallback(
    (event: LayoutChangeEvent) => {
      const width = layoutWidth(event);
      setLabels((current) =>
        current?.key === key && current.width === width ? current : { key, width },
      );
    },
    [key],
  );
  return { measured: labels?.key === key, width: labels?.width ?? Infinity, onLayout };
}

function useSummaryLayout(sources: readonly SidebarSource[], fontKey: string, caption: string | null) {
  const key = `${fontKey}:${caption ?? ""}:${sidebarMeasureKey(sources)}`;
  const [available, setAvailable] = useState(0);
  const regular = useLabelWidth(key);
  const compact = useLabelWidth(key);
  const onAvailableLayout = useCallback((event: LayoutChangeEvent) => {
    setAvailable(layoutWidth(event));
  }, []);
  const spareWidth = available - regular.width;
  const meterCount = sources.reduce((count, source) => count + source.values.length, 0);
  const roomPerMeter = Math.floor(spareWidth / meterCount) - LINE_GAPS.regular.withinSource;
  const preferredWidth = sources.length <= 3 ? roomPerMeter : METER_WIDTH;
  const meterWidth = regular.measured && roomPerMeter >= METER_WIDTH ? preferredWidth : 0;
  const spacing: LineSpacing | null = spareWidth >= 0 ? "regular" : available >= compact.width ? "compact" : null;
  return { key, regular, compact, available, spacing, meterWidth, onAvailableLayout };
}

const MEASURE_BOX: ViewStyle = { position: "absolute", top: 0, left: 0, width: 10_000, opacity: 0 };

// As host-monitor's footer item does: wait for the pointer to rest, so passing over stays quiet.

function NameTooltip({ theme }: { readonly theme: PluginTheme }) {
  const role = roles(theme);
  return (
    <View
      pointerEvents="none"
      style={{
        position: "absolute",
        bottom: "100%",
        left: 8,
        marginBottom: space(1),
        zIndex: 10,
        paddingHorizontal: space(2),
        paddingVertical: space(1),
        borderRadius: RADIUS.md,
        borderWidth: 1,
        borderColor: role.border,
        backgroundColor: role.highlight,
      }}
    >
      <Text numberOfLines={1} style={{ color: role.foreground, fontSize: theme.fontSize?.sm ?? TEXT.xs.fontSize }}>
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
    const timer = setTimeout(() => setShown(true), DELAY_MS.sidebarTooltip);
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
  caption,
  active,
  onPress,
}: {
  readonly theme: PluginTheme;
  readonly layout: PluginSidebarItemProps["layout"];
  readonly sources: readonly SidebarSource[];
  readonly caption: string | null;
  readonly active: boolean;
  readonly onPress: () => void;
}) {
  const role = roles(theme);
  const { fontScale } = useWindowDimensions();
  const fontKey = `${theme.fontSize?.sm ?? ""}:${fontScale}`;
  const measure = useSummaryLayout(sources, fontKey, caption);
  const touch = hostLayout.platform !== "web";
  const hover = withAlpha(role.foreground, 0.06);
  const selected = withAlpha(role.foreground, 0.1);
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
              paddingVertical: space(1),
              paddingHorizontal: space(2),
              borderRadius: RADIUS.lg,
              backgroundColor: pressed || active ? selected : hovered ? hover : undefined,
            },
          ];
        }}
      >
        <View
          onLayout={measure.onAvailableLayout}
          pointerEvents="none"
          style={{ flex: 1, minWidth: 0, flexDirection: "row", alignItems: "center" }}
        >
          {measure.spacing ? (
            <SummaryLine
              theme={theme}
              sources={sources}
              caption={caption}
              meterWidth={measure.meterWidth}
              spacing={measure.spacing}
            />
          ) : measure.available ? (
            <SummaryGrid
              theme={theme}
              sources={sources}
              caption={caption}
              available={measure.available}
              fontScale={fontScale}
            />
          ) : null}
        </View>
        {measure.regular.measured && measure.compact.measured ? null : (
          <View
            key={measure.key}
            style={MEASURE_BOX}
            pointerEvents="none"
            aria-hidden
            accessibilityElementsHidden
            importantForAccessibility="no-hide-descendants"
          >
            <View style={MEASURED_LINE} onLayout={measure.regular.onLayout}>
              <SummaryLine theme={theme} sources={sources} caption={caption} />
            </View>
            <View style={MEASURED_LINE} onLayout={measure.compact.onLayout}>
              <SummaryLine theme={theme} sources={sources} caption={caption} spacing="compact" />
            </View>
          </View>
        )}
      </Pressable>
      {tooltip ? <NameTooltip theme={theme} /> : null}
    </View>
  );
}

export function UsageSidebarItem({
  currentScreen,
  openScreen,
  theme,
  layout,
}: PluginSidebarItemProps) {
  const { sources, caption } = useSidebarSources();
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
      caption={caption}
      active={active}
      onPress={open}
    />
  );
}
