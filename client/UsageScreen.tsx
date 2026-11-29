// Ported from T3 Code (MIT, Copyright (c) 2026 T3 Tools Inc.):
// apps/web/src/components/usage/UsagePage.tsx (header, filters and page layout).
import type { PluginTheme } from "@getpaseo/plugin";
import {
  type PluginPaseoApi,
  type PluginScreenProps,
  usePaseo,
  useRpc,
} from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import { skipToken, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { type ReactNode, useMemo, useState } from "react";
import { ActivityIndicator, Pressable, ScrollView, Text, View } from "react-native";
import { listResetCredits } from "../shared/resetCredits.js";
import type { UsageProvider } from "../shared/usage.js";
import {
  ALL_PROVIDERS,
  PROVIDER_LABELS,
  PROVIDER_ORDER,
  providerFilterLabel,
  summarizeUsage,
  usageNotices,
} from "./aggregate.js";
import { LimitsView } from "./LimitsView.js";
import { MachineFilter } from "./MachineFilter.js";
import { machineNotice } from "./machines.js";
import { ProviderMark } from "./providers.js";
import { reportToProviderUsage, type UsageReportEntry } from "./usageReports.js";
import { FilterMenu, Segmented, textStyles } from "./ui.js";
import { UsageOverview } from "./UsageOverview.js";
import { KEEP_MS, useMachineUsage } from "./useMachineUsage.js";
import { localTimeZone, RANGE_OPTIONS, type UsageRange } from "./window.js";

type UsageTab = "cost" | "tokens" | "limits";

const TAB_OPTIONS = [
  { value: "cost", label: "Cost" },
  { value: "tokens", label: "Tokens" },
  { value: "limits", label: "Limits" },
] as const;

function ProviderFilter({
  theme,
  visible,
  onChange,
}: {
  readonly theme: PluginTheme;
  readonly visible: ReadonlySet<UsageProvider>;
  readonly onChange: (next: ReadonlySet<UsageProvider>) => void;
}) {
  const toggle = (provider: UsageProvider) => {
    const next = new Set(visible);
    if (next.has(provider)) next.delete(provider);
    else next.add(provider);
    if (next.size > 0) onChange(next);
  };
  return (
    <FilterMenu
      theme={theme}
      label={providerFilterLabel(visible)}
      accessibilityLabel="Filter providers"
      all={{
        label: "All providers",
        checked: visible.size === PROVIDER_ORDER.length,
        onPress: () => onChange(ALL_PROVIDERS),
      }}
      options={PROVIDER_ORDER.map((provider) => ({
        key: provider,
        label: PROVIDER_LABELS[provider],
        checked: visible.has(provider),
        onPress: () => toggle(provider),
        leading: <ProviderMark provider={provider} size={14} theme={theme} />,
      }))}
    />
  );
}

function LoadingBlock({ theme }: { readonly theme: PluginTheme }) {
  return (
    <View style={{ height: 320, alignItems: "center", justifyContent: "center", gap: 8 }}>
      <ActivityIndicator color={theme.colors.foregroundMuted} />
      <Text accessibilityLiveRegion="polite" style={textStyles(theme).muted}>
        Loading usage…
      </Text>
    </View>
  );
}

function RefreshButton({
  theme,
  busy,
  onPress,
}: {
  readonly theme: PluginTheme;
  readonly busy: boolean;
  readonly onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel="Refresh usage"
      accessibilityState={{ busy, disabled: busy }}
      disabled={busy}
      onPress={onPress}
      hitSlop={6}
      style={{ padding: 6, borderRadius: 6 }}
    >
      {busy ? (
        <ActivityIndicator
          accessibilityLabel="Refreshing usage"
          color={theme.colors.foregroundMuted}
        />
      ) : (
        <Icon name="RefreshCw" size={16} color={theme.colors.foregroundMuted} />
      )}
    </Pressable>
  );
}

function useUsageData(
  host: PluginScreenProps["host"],
  tab: UsageTab,
  range: UsageRange,
  timeZone: string,
  hidden: ReadonlySet<string>,
) {
  const { usage: reportsApi }: Partial<Pick<PluginPaseoApi, "usage">> = usePaseo();
  const onLimits = tab === "limits";
  const queryClient = useQueryClient();
  const usage = useMachineUsage(host, range, timeZone, tab !== "limits", hidden);
  // Read the reports Paseo has already captured, as its own app does: from the host's cache, and
  // each report as it arrives, so a slow provider does not hold up the others' cards.
  const limitsKey = ["usage-reports"] as const;
  const fetchLimits = async (api: PluginPaseoApi["usage"], forceRefresh: boolean) => {
    const seen = new Map<string, UsageReportEntry>();
    const publish = () =>
      queryClient.setQueryData(limitsKey, { reports: [...seen.values()], now: Date.now() });
    const { reports } = await api.listReports({ forceRefresh }, (report) => {
      seen.set(report.id, report);
      publish();
    });
    return { reports, now: Date.now() };
  };
  const limits = useQuery({
    queryKey: limitsKey,
    queryFn: reportsApi ? () => fetchLimits(reportsApi, false) : skipToken,
    staleTime: 60_000,
    gcTime: KEEP_MS,
    enabled: onLimits,
  });
  const refreshLimits = useMutation({
    mutationFn: (api: PluginPaseoApi["usage"]) => fetchLimits(api, true),
    onSuccess: (data) => queryClient.setQueryData(limitsKey, data),
  });
  const limitProviders = useMemo(
    () =>
      limits.data?.reports.map((report) => reportToProviderUsage(report, limits.data.now)) ?? null,
    [limits.data],
  );
  // Banked resets come from this plugin's daemon; the limits show without them while they load.
  const listCredits = useRpc(listResetCredits);
  const credits = useQuery({
    queryKey: ["reset-credits"],
    queryFn: () => listCredits({}),
    staleTime: 60_000,
    gcTime: KEEP_MS,
    enabled: onLimits && Boolean(reportsApi),
  });
  const refreshingLimits = limits.isFetching || refreshLimits.isPending || credits.isFetching;
  return {
    usage: usage.usage,
    machines: usage,
    limitsUnavailable: onLimits && !reportsApi,
    limits:
      limits.data && limitProviders
        ? { providers: limitProviders, now: limits.data.now }
        : undefined,
    credits: credits.data,
    stale: usage.stale,
    refreshing: onLimits ? refreshingLimits : usage.refreshing,
    error: onLimits ? (limits.error ?? refreshLimits.error) : usage.error,
    refresh: () => {
      if (!onLimits) {
        usage.refresh();
        return;
      }
      if (!reportsApi) return;
      refreshLimits.mutate(reportsApi);
      void credits.refetch();
    },
  };
}

type UsageData = ReturnType<typeof useUsageData>;

function ScreenBody({
  theme,
  compact,
  tab,
  visible,
  data,
  caption,
}: {
  readonly theme: PluginTheme;
  readonly compact: boolean;
  readonly tab: UsageTab;
  readonly visible: ReadonlySet<UsageProvider>;
  readonly data: UsageData;
  /** Which machines the figures cover, or which host the limits come from, one fact per line. */
  readonly caption: readonly string[] | null;
}) {
  const content = (
    <ScreenContent theme={theme} compact={compact} tab={tab} visible={visible} data={data} />
  );
  if (!caption) return content;
  return (
    <View style={{ gap: 16 }}>
      <View accessibilityLiveRegion="polite" style={{ gap: 2 }}>
        {caption.map((line, index) => (
          <Text key={`${index}:${line}`} style={textStyles(theme).label}>
            {line}
          </Text>
        ))}
      </View>
      {content}
    </View>
  );
}

function ScreenContent({
  theme,
  compact,
  tab,
  visible,
  data,
}: {
  readonly theme: PluginTheme;
  readonly compact: boolean;
  readonly tab: UsageTab;
  readonly visible: ReadonlySet<UsageProvider>;
  readonly data: UsageData;
}) {
  const overview = useMemo(
    () =>
      data.usage ? summarizeUsage(data.usage.summary, data.usage.request.periods, visible) : null,
    [data.usage, visible],
  );
  const notices = useMemo(
    () => (data.usage ? usageNotices(data.usage.summary, visible) : []),
    [data.usage, visible],
  );
  if (data.limitsUnavailable) {
    return (
      <Text style={textStyles(theme).muted}>
        Usage limits are unavailable in this version of Paseo.
      </Text>
    );
  }
  if (data.error) {
    return (
      <Text style={[textStyles(theme).muted, { color: theme.colors.statusDanger }]}>
        {data.error.message}
      </Text>
    );
  }
  if (tab === "limits") {
    return data.limits ? (
      <LimitsView
        theme={theme}
        compact={compact}
        providers={data.limits.providers}
        credits={data.credits}
        visible={visible}
        now={data.limits.now}
        onRedeemed={data.refresh}
      />
    ) : (
      <LoadingBlock theme={theme} />
    );
  }
  if (!overview || !data.usage) return <LoadingBlock theme={theme} />;
  return (
    <View style={{ opacity: data.stale ? 0.5 : 1 }}>
      <UsageOverview
        theme={theme}
        compact={compact}
        overview={overview}
        metric={tab}
        resolution={data.usage.request.input.resolution}
        notices={notices}
      />
    </View>
  );
}

function ScreenHeader({
  theme,
  compact,
  visible,
  onVisibleChange,
  machineFilter,
  controls,
  trailing,
}: {
  readonly theme: PluginTheme;
  readonly compact: boolean;
  readonly visible: ReadonlySet<UsageProvider>;
  readonly onVisibleChange: (next: ReadonlySet<UsageProvider>) => void;
  readonly machineFilter: ReactNode;
  readonly controls: ReactNode;
  /** Sits at the right end of the breadcrumb row. */
  readonly trailing?: ReactNode;
}) {
  return (
    <View
      style={{
        zIndex: 10,
        minHeight: 48,
        paddingLeft: compact ? 16 : 20,
        paddingRight: compact ? 8 : 12,
        paddingVertical: 8,
        gap: 8,
        flexDirection: compact ? "column" : "row",
        alignItems: compact ? "stretch" : "center",
        justifyContent: "space-between",
        borderBottomWidth: 1,
        borderBottomColor: theme.colors.border,
      }}
    >
      <View style={{ flexDirection: "row", alignItems: "center", gap: 10, zIndex: 20 }}>
        <Text
          accessibilityRole="header"
          style={{ color: theme.colors.foregroundMuted, fontSize: 14 }}
        >
          Usage
        </Text>
        <Text style={{ color: theme.colors.foregroundMuted, fontSize: 14 }}>/</Text>
        <ProviderFilter theme={theme} visible={visible} onChange={onVisibleChange} />
        {machineFilter ? (
          <>
            <Text style={{ color: theme.colors.foregroundMuted, fontSize: 14 }}>/</Text>
            {machineFilter}
          </>
        ) : null}
        {trailing ? <View style={{ marginLeft: "auto" }}>{trailing}</View> : null}
      </View>
      {controls}
    </View>
  );
}

const ALL_MACHINES: ReadonlySet<string> = new Set();

export function UsageScreen({ theme, layout, host }: PluginScreenProps) {
  const compact = layout.compact;
  const [tab, setTab] = useState<UsageTab>("cost");
  const [range, setRange] = useState<UsageRange>("24h");
  const [visible, setVisible] = useState<ReadonlySet<UsageProvider>>(ALL_PROVIDERS);
  const [hidden, setHidden] = useState<ReadonlySet<string>>(ALL_MACHINES);
  const timeZone = useMemo(localTimeZone, []);
  const data = useUsageData(host, tab, range, timeZone, hidden);
  const { hosts, merged } = data.machines;
  const onLimits = tab === "limits";
  const filterable = hosts.filter((entry) => entry.state !== "not-installed").length > 1;
  const machineFilter =
    filterable && !onLimits ? (
      <MachineFilter
        theme={theme}
        hosts={hosts}
        hidden={hidden}
        timeZone={timeZone}
        onChange={setHidden}
      />
    ) : null;
  const caption = onLimits
    ? hosts.length > 1
      ? [`Limits from ${host.label}`]
      : null
    : machineNotice(
        hosts.filter((entry) => !hidden.has(entry.serverId)),
        merged,
        timeZone,
      );

  const period =
    tab === "limits" ? null : (
      <Segmented
        theme={theme}
        label="Usage period"
        options={RANGE_OPTIONS}
        value={range}
        onChange={setRange}
      />
    );
  const metric = (
    <Segmented
      theme={theme}
      label="Usage metric"
      options={TAB_OPTIONS}
      value={tab}
      onChange={setTab}
    />
  );
  const refresh = data.limitsUnavailable ? null : (
    <RefreshButton theme={theme} busy={data.refreshing} onPress={data.refresh} />
  );
  // On a phone the tabs sit on their own row so hiding the period on Limits cannot shift them,
  // and refresh moves up beside the breadcrumb.
  const controls = compact ? (
    <View style={{ gap: 8 }}>
      <View style={{ flexDirection: "row" }}>{metric}</View>
      {period ? (
        <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ flexGrow: 0 }}>
          {period}
        </ScrollView>
      ) : null}
    </View>
  ) : (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
      {period}
      {metric}
      {refresh}
    </View>
  );

  return (
    <View style={{ flex: 1, backgroundColor: theme.colors.surface0 }}>
      <ScreenHeader
        theme={theme}
        compact={compact}
        visible={visible}
        onVisibleChange={setVisible}
        machineFilter={machineFilter}
        controls={controls}
        trailing={compact ? refresh : null}
      />
      <ScrollView style={{ flex: 1 }} contentContainerStyle={{ alignItems: "center" }}>
        <View
          style={{
            width: "100%",
            maxWidth: 1104,
            paddingHorizontal: compact ? 16 : 24,
            paddingTop: compact ? 20 : 32,
            paddingBottom: 48,
          }}
        >
          <ScreenBody
            theme={theme}
            compact={compact}
            tab={tab}
            visible={visible}
            data={data}
            caption={caption}
          />
        </View>
      </ScrollView>
    </View>
  );
}
