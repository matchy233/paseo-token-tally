import type { PluginTheme, RpcOutput } from "@getpaseo/plugin";
import { type PluginSidebarItemProps, usePaseo, useSettings } from "@getpaseo/plugin/client";
import { SidebarRow } from "@getpaseo/plugin/client/ui";
import { skipToken, useQuery, useQueryClient } from "@tanstack/react-query";
import { Fragment, memo, type ReactNode, useMemo, useState } from "react";
import { Pressable, Text, useWindowDimensions, View } from "react-native";
import type { listAntigravityLoginLimits } from "../shared/antigravityLimits.js";
import type { listClaudeLoginLimits } from "../shared/claudeLimits.js";
import { ALL_QUOTA_PROVIDERS } from "./aggregate.js";
import { parseRgb, withAlpha } from "./glass.js";
import { limitsModel } from "./limitCards.js";
import { limitsReader, readUsageReports, USAGE_REPORTS_KEY } from "./limitsReader.js";
import { ProviderMark } from "./providers.js";
import { DELAY_MS, GAP, ICON, RADIUS, roles, space, TABULAR, TYPE } from "./scale.js";
import { sidebarAccessibilityLabel, type SidebarSource, sidebarSources } from "./sidebarSummary.js";
import { row } from "./style.js";
import { useDelayedFlag } from "./ui.js";
import { ANTIGRAVITY_KEY, CLAUDE_KEY } from "./useLimitsData.js";
import { KEEP_MS } from "./useMachineUsage.js";
import { storedPreferences, USAGE_PREFERENCES } from "./usagePreferences.js";

export const USAGE_SCREEN_ID = "usage";

const TITLE = "Token Tally";
/** How often the footer re-reads the reports Paseo already keeps on the host. */
const POLL_MS = 60_000;

interface Summary {
  readonly theme: PluginTheme;
  readonly sources: readonly SidebarSource[];
  /** Says that the figures are what was used, not what is left. */
  readonly caption: string | null;
}

/**
 * Plan limits for the footer. Paseo's reports are read here; the Claude and Antigravity logins
 * this plugin reads itself call provider APIs, so the footer only shows the copies the Usage
 * screen last fetched.
 */
function useSidebarSources(): Omit<Summary, "theme"> {
  const readLimits = limitsReader(usePaseo());
  const client = useQueryClient();
  const { data: limits, dataUpdatedAt } = useQuery({
    queryKey: USAGE_REPORTS_KEY,
    queryFn: readLimits ? () => readUsageReports(client, readLimits) : skipToken,
    staleTime: POLL_MS,
    gcTime: KEEP_MS,
    refetchInterval: POLL_MS,
  });
  const { data: claude } = useQuery<RpcOutput<typeof listClaudeLoginLimits>>({
    queryKey: CLAUDE_KEY,
    queryFn: skipToken,
  });
  const { data: antigravity } = useQuery<RpcOutput<typeof listAntigravityLoginLimits>>({
    queryKey: ANTIGRAVITY_KEY,
    queryFn: skipToken,
  });
  const mode = storedPreferences(useSettings(USAGE_PREFERENCES))?.limitDisplayMode ?? "remaining";
  const sources = useMemo(() => {
    if (!limits) return [];
    const { pools } = limitsModel(
      limits.providers,
      ALL_QUOTA_PROVIDERS,
      dataUpdatedAt,
      undefined,
      claude?.accounts,
      antigravity?.accounts,
    );
    return sidebarSources(pools, mode);
  }, [limits, dataUpdatedAt, claude, antigravity, mode]);
  return { sources, caption: mode === "used" ? "Used" : null };
}

const ICON_SIZE = ICON["3.5"];
const METER_WIDTH = 24;

const windowName = (shortLabel: string) => (shortLabel === "wk" ? "Wk" : shortLabel);
const fontSizeOf = (theme: PluginTheme) => theme.fontSize?.sm ?? TYPE.label.fontSize;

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
  const fontSize = fontSizeOf(theme);
  return (
    <Text
      numberOfLines={1}
      style={{
        color: muted ? role.muted : role.foreground,
        fontSize,
        lineHeight: Math.ceil((fontSize * 4) / 3),
        fontVariant: TABULAR,
        flexShrink: 0,
      }}
    >
      {children}
    </Text>
  );
}

/**
 * Every provider in one row, with a line and `gap` on both of its sides between two of them. Only
 * the bars shrink, each with the gap after it, so they make room for longer figures until the row
 * is measured again.
 */
const SummaryLine = memo(function SummaryLine({
  theme,
  sources,
  caption,
  gap,
  meterWidth = 0,
}: Summary & { readonly gap: number; readonly meterWidth?: number }) {
  const { foreground, muted, border } = roles(theme);
  const [track, fill] = parseRgb(foreground)
    ? [withAlpha(foreground, 0.12), withAlpha(foreground, 0.45)]
    : [border, muted];
  const divider = (
    <View
      style={{
        alignSelf: "stretch",
        width: 1,
        marginHorizontal: gap - GAP.inline,
        backgroundColor: border,
      }}
    />
  );
  return (
    <>
      {caption ? (
        <SummaryText theme={theme} muted>
          {caption}
        </SummaryText>
      ) : null}
      {sources.map(({ key, provider, values }, at) => (
        <Fragment key={key}>
          {at > 0 || caption ? divider : null}
          <ProviderMark provider={provider} size={ICON_SIZE} theme={theme} />
          {values.map(({ shortLabel, percent }, index) => (
            <Fragment key={shortLabel}>
              {index > 0 ? (
                <SummaryText theme={theme} muted>
                  ·
                </SummaryText>
              ) : null}
              {shortLabel ? (
                <SummaryText theme={theme} muted>
                  {windowName(shortLabel)}
                </SummaryText>
              ) : null}
              {meterWidth > 0 ? (
                <View
                  style={{
                    flexDirection: "row",
                    flexShrink: 1,
                    width: meterWidth + GAP.inline,
                    marginRight: -GAP.inline,
                    overflow: "hidden",
                  }}
                >
                  <View
                    aria-hidden
                    testID="token-tally-quota-meter"
                    style={{
                      flex: 1,
                      marginRight: GAP.inline,
                      height: 5,
                      borderRadius: RADIUS.full,
                      backgroundColor: track,
                      overflow: "hidden",
                    }}
                  >
                    <View
                      style={{
                        width: percent,
                        height: "100%",
                        borderRadius: RADIUS.full,
                        backgroundColor: fill,
                      }}
                    />
                  </View>
                </View>
              ) : null}
              <SummaryText theme={theme}>{percent}</SummaryText>
            </Fragment>
          ))}
        </Fragment>
      ))}
    </>
  );
});

const windowRank = (shortLabel: string) =>
  shortLabel === "wk" ? 1 : ["mo", "API", ""].includes(shortLabel) ? 2 : 0;

/** A column for each provider and a row for each window, in as many blocks as the width needs. */
function SummaryGrid({
  theme,
  sources,
  caption,
  available,
}: Summary & { readonly available: number }) {
  const { fontScale } = useWindowDimensions();
  const scale = Math.max(1, (fontSizeOf(theme) / 12) * fontScale);
  const labelsOf = (shown: readonly SidebarSource[]) => [
    ...new Set(shown.flatMap(({ values }) => values.map(({ shortLabel }) => shortLabel))),
  ];
  const longest = Math.max(...labelsOf(sources).map((label) => (label || "Other").length));
  const labelRoom = Math.ceil((Math.max(18, longest * 7) + (caption ? 30 : 0)) * scale);
  const columnRoom = Math.ceil(30 * scale) + ICON_SIZE + 2 * GAP.inline;
  const capacity = Math.max(1, Math.floor((available - labelRoom) / columnRoom));
  const blocks = Math.ceil(sources.length / capacity);
  const columns = Math.ceil(sources.length / blocks);
  return (
    <View style={{ flex: 1, gap: GAP.inline }}>
      {Array.from({ length: Math.ceil(sources.length / columns) }, (_, block) => {
        const shown = sources.slice(block * columns, (block + 1) * columns);
        const labels = labelsOf(shown).sort((a, b) => windowRank(a) - windowRank(b));
        return (
          <View key={shown[0]!.key} style={row(GAP.inline)}>
            {caption ? (
              <SummaryText theme={theme} muted>
                {caption}
              </SummaryText>
            ) : null}
            <View style={{ alignItems: "flex-end" }}>
              {labels.map((label) => (
                <SummaryText key={label} theme={theme} muted>
                  {windowName(label) || "Other"}
                </SummaryText>
              ))}
            </View>
            {shown.map(({ key, provider, values }) => (
              <View
                key={key}
                style={row(GAP.inline, { flex: 1, maxWidth: columnRoom + GAP.inline })}
              >
                <ProviderMark provider={provider} size={ICON_SIZE} theme={theme} />
                <View style={{ alignItems: "flex-end" }}>
                  {labels.map((label) => (
                    <SummaryText key={label} theme={theme}>
                      {values.find(({ shortLabel }) => shortLabel === label)?.percent ?? "—"}
                    </SummaryText>
                  ))}
                </View>
              </View>
            ))}
          </View>
        );
      })}
    </View>
  );
}

function SidebarSummary({
  touch,
  active,
  onPress,
  ...summary
}: Summary & {
  readonly touch: boolean;
  readonly active: boolean;
  readonly onPress: () => void;
}) {
  const { theme, sources, caption } = summary;
  const [available, setAvailable] = useState(0);
  /** What the summary needs in one row with regular gaps. */
  const [needed, setNeeded] = useState(0);
  const [resting, setResting] = useState(false);
  const tooltip = useDelayedFlag(resting, DELAY_MS.sidebarTooltip);
  const role = roles(theme);

  const spare = available - needed;
  const dividers = sources.length - (caption ? 0 : 1);
  const fitsClosely = spare + 2 * dividers * (GAP.related - GAP.inline) >= 0;
  const values = sources.reduce((count, source) => count + source.values.length, 0);
  const room = Math.floor(spare / values) - GAP.inline;
  const meterWidth = room < METER_WIDTH ? 0 : sources.length <= 3 ? room : METER_WIDTH;
  return (
    <View style={{ width: "100%" }}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={sidebarAccessibilityLabel(TITLE, sources)}
        accessibilityState={{ selected: active }}
        onPress={() => {
          setResting(false);
          onPress();
        }}
        onHoverIn={() => setResting(true)}
        onHoverOut={() => setResting(false)}
        testID="token-tally-sidebar-usage"
        style={(state) => {
          const { pressed, hovered } = state as { pressed: boolean; hovered?: boolean };
          const shade = pressed || active ? 0.1 : hovered ? 0.06 : 0;
          return {
            width: "100%",
            flexDirection: "row",
            alignItems: "center",
            overflow: "hidden",
            minHeight: space(touch ? 11 : 7),
            paddingVertical: space(1),
            paddingHorizontal: space(2),
            borderRadius: RADIUS.lg,
            backgroundColor: shade ? withAlpha(role.foreground, shade) : undefined,
          };
        }}
      >
        <View
          onLayout={({ nativeEvent }) => setAvailable(nativeEvent.layout.width)}
          pointerEvents="none"
          style={row(GAP.inline, { flex: 1 })}
        >
          {available === 0 || needed === 0 ? null : fitsClosely ? (
            <SummaryLine
              {...summary}
              gap={spare >= 0 ? GAP.related : GAP.inline}
              meterWidth={meterWidth}
            />
          ) : (
            <SummaryGrid {...summary} available={available} />
          )}
        </View>
        <View
          aria-hidden
          pointerEvents="none"
          style={{ position: "absolute", width: 0, height: 0, overflow: "hidden" }}
        >
          <View style={{ width: 10_000, flexDirection: "row" }}>
            <View
              onLayout={({ nativeEvent }) => setNeeded(nativeEvent.layout.width)}
              style={row(GAP.inline)}
            >
              <SummaryLine {...summary} gap={GAP.related} />
            </View>
          </View>
        </View>
      </Pressable>
      {tooltip ? (
        <View
          pointerEvents="none"
          style={{
            position: "absolute",
            bottom: "100%",
            left: space(2),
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
          <Text numberOfLines={1} style={{ color: role.foreground, fontSize: fontSizeOf(theme) }}>
            {TITLE}
          </Text>
        </View>
      ) : null}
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
  const open = () => openScreen({ screenId: USAGE_SCREEN_ID });
  if (sources.length === 0) {
    return <SidebarRow icon="ChartArea" label={TITLE} active={active} onPress={open} />;
  }
  return (
    <SidebarSummary
      theme={theme}
      sources={sources}
      caption={caption}
      touch={layout.platform !== "web"}
      active={active}
      onPress={open}
    />
  );
}
