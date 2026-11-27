// Ported from T3 Code (MIT, Copyright (c) 2026 T3 Tools Inc.):
// apps/web/src/components/usage/UsagePage.tsx (header, filters and page layout).
import type { PluginTheme } from "@getpaseo/plugin";
import { type PluginScreenProps, usePaseo, useRpc } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { type ReactNode, useMemo, useState } from "react";
import { ActivityIndicator, Pressable, ScrollView, Text, View } from "react-native";
import { listResetCredits } from "../shared/resetCredits.js";
import { getUsageSummary, type UsageProvider } from "../shared/usage.js";
import {
  ALL_PROVIDERS,
  PROVIDER_LABELS,
  PROVIDER_ORDER,
  providerFilterLabel,
  summarizeUsage,
  usageNotices,
} from "./aggregate.js";
import { LimitsView } from "./LimitsView.js";
import { ProviderMark } from "./providers.js";
import { reportToProviderUsage, type UsageReportEntry } from "./usageReports.js";
import { Segmented, textStyles } from "./ui.js";
import { UsageOverview } from "./UsageOverview.js";
import { localTimeZone, RANGE_OPTIONS, usageWindow, type UsageRange } from "./window.js";

type UsageTab = "cost" | "tokens" | "limits";

/** Reopening Usage shows the last answer at once and refreshes behind it, as T3 does. */
const KEEP_MS = 30 * 60_000;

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
  const [open, setOpen] = useState(false);
  const toggle = (provider: UsageProvider) => {
    const next = new Set(visible);
    if (next.has(provider)) next.delete(provider);
    else next.add(provider);
    if (next.size > 0) onChange(next);
  };
  const option = (
    key: string,
    label: string,
    checked: boolean,
    onPress: () => void,
    mark?: UsageProvider,
  ) => (
    <Pressable
      key={key}
      accessibilityRole="checkbox"
      accessibilityState={{ checked }}
      onPress={onPress}
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: 8,
        paddingHorizontal: 10,
        paddingVertical: 7,
        borderRadius: 6,
      }}
    >
      <View style={{ width: 14 }}>
        {checked ? <Icon name="Check" size={14} color={theme.colors.foreground} /> : null}
      </View>
      {mark ? <ProviderMark provider={mark} size={14} theme={theme} /> : null}
      <Text style={{ color: theme.colors.foreground, fontSize: 13 }}>{label}</Text>
    </Pressable>
  );
  return (
    <View style={{ zIndex: 20 }}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Filter providers"
        accessibilityState={{ expanded: open }}
        onPress={() => setOpen((value) => !value)}
        style={{ flexDirection: "row", alignItems: "center", gap: 4 }}
      >
        <Text style={{ color: theme.colors.foreground, fontSize: 14, fontWeight: "500" }}>
          {providerFilterLabel(visible)}
        </Text>
        <Icon name="ChevronDown" size={14} color={theme.colors.foregroundMuted} />
      </Pressable>
      {open ? (
        <View
          style={{
            position: "absolute",
            top: 28,
            left: -8,
            minWidth: 200,
            padding: 4,
            borderRadius: 10,
            borderWidth: 1,
            borderColor: theme.colors.border,
            backgroundColor: theme.colors.surface1,
            shadowColor: "#000",
            shadowOpacity: 0.12,
            shadowRadius: 12,
            shadowOffset: { width: 0, height: 4 },
            elevation: 6,
          }}
        >
          {option("all", "All providers", visible.size === PROVIDER_ORDER.length, () => {
            onChange(ALL_PROVIDERS);
            setOpen(false);
          })}
          {PROVIDER_ORDER.map((provider) =>
            option(
              provider,
              PROVIDER_LABELS[provider],
              visible.has(provider),
              () => toggle(provider),
              provider,
            ),
          )}
        </View>
      ) : null}
    </View>
  );
}

function LoadingBlock({ theme }: { readonly theme: PluginTheme }) {
  return (
    <View style={{ height: 320, alignItems: "center", justifyContent: "center" }}>
      <ActivityIndicator accessibilityLabel="Loading usage" color={theme.colors.foregroundMuted} />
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
      style={{ padding: 6, borderRadius: 6, opacity: busy ? 0.4 : 1 }}
    >
      <Icon name="RefreshCw" size={16} color={theme.colors.foregroundMuted} />
    </Pressable>
  );
}

function useUsageData(tab: UsageTab, range: UsageRange) {
  const timeZone = useMemo(localTimeZone, []);
  const summarize = useRpc(getUsageSummary);
  const paseo = usePaseo();
  const queryClient = useQueryClient();
  const usageKey = ["usage-summary", range, timeZone] as const;
  const fetchUsage = async (refresh: boolean) => {
    const request = usageWindow(range, new Date(), timeZone);
    const summary = await summarize(refresh ? { ...request.input, refresh: true } : request.input);
    return { request, summary };
  };
  const usage = useQuery({
    queryKey: usageKey,
    queryFn: () => fetchUsage(false),
    placeholderData: keepPreviousData,
    staleTime: 60_000,
    gcTime: KEEP_MS,
    enabled: tab !== "limits",
  });
  const refreshUsage = useMutation({
    mutationFn: () => fetchUsage(true),
    onSuccess: (data) => queryClient.setQueryData(usageKey, data),
  });
  // Read the reports Paseo has already captured, as its own app does: from the host's cache, and
  // each report as it arrives, so a slow provider does not hold up the others' cards.
  const limitsKey = ["usage-reports"] as const;
  const fetchLimits = async (forceRefresh: boolean) => {
    const seen = new Map<string, UsageReportEntry>();
    const publish = () =>
      queryClient.setQueryData(limitsKey, { reports: [...seen.values()], now: Date.now() });
    const { reports } = await paseo.usage.listReports({ forceRefresh }, (report) => {
      seen.set(report.id, report);
      publish();
    });
    return { reports, now: Date.now() };
  };
  const limits = useQuery({
    queryKey: limitsKey,
    queryFn: () => fetchLimits(false),
    staleTime: 60_000,
    gcTime: KEEP_MS,
    enabled: tab === "limits",
  });
  const refreshLimits = useMutation({
    mutationFn: () => fetchLimits(true),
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
    enabled: tab === "limits",
  });
  const onLimits = tab === "limits";
  const refreshingLimits = limits.isFetching || refreshLimits.isPending || credits.isFetching;
  const refreshingUsage = usage.isFetching || refreshUsage.isPending;
  return {
    usage: usage.data,
    limits:
      limits.data && limitProviders
        ? { providers: limitProviders, now: limits.data.now }
        : undefined,
    credits: credits.data,
    stale: usage.isPlaceholderData || refreshUsage.isPending,
    refreshing: onLimits ? refreshingLimits : refreshingUsage,
    error: onLimits ? (limits.error ?? refreshLimits.error) : (usage.error ?? refreshUsage.error),
    refresh: () => {
      if (!onLimits) return refreshUsage.mutate();
      refreshLimits.mutate();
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
  controls,
  trailing,
}: {
  readonly theme: PluginTheme;
  readonly compact: boolean;
  readonly visible: ReadonlySet<UsageProvider>;
  readonly onVisibleChange: (next: ReadonlySet<UsageProvider>) => void;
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
        {trailing ? <View style={{ marginLeft: "auto" }}>{trailing}</View> : null}
      </View>
      {controls}
    </View>
  );
}

export function UsageScreen({ theme, layout }: PluginScreenProps) {
  const compact = layout.compact;
  const [tab, setTab] = useState<UsageTab>("cost");
  const [range, setRange] = useState<UsageRange>("24h");
  const [visible, setVisible] = useState<ReadonlySet<UsageProvider>>(ALL_PROVIDERS);
  const data = useUsageData(tab, range);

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
  const refresh = <RefreshButton theme={theme} busy={data.refreshing} onPress={data.refresh} />;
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
          <ScreenBody theme={theme} compact={compact} tab={tab} visible={visible} data={data} />
        </View>
      </ScrollView>
    </View>
  );
}
