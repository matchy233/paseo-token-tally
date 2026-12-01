// Ported from T3 Code (MIT, Copyright (c) 2026 T3 Tools Inc.):
// apps/web/src/components/usage/UsagePage.tsx (header, filters and page layout).
import type { PluginTheme } from "@getpaseo/plugin";
import { type PluginScreenProps, usePaseo, useRpc } from "@getpaseo/plugin/client";
import { Icon, ScrollView } from "@getpaseo/plugin/client/ui";
import { skipToken, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { type ReactNode, useMemo, useState } from "react";
import { ActivityIndicator, Pressable, Text, View } from "react-native";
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
import { type LimitsReader, limitsReader } from "./limitsReader.js";
import { LimitsView } from "./LimitsView.js";
import type { HostUsage } from "./hosts.js";
import { MachineFilter } from "./MachineFilter.js";
import { machineNotice } from "./machines.js";
import { overrideNotices } from "./priceEditor.js";
import { PriceEditor } from "./PriceEditorModal.js";
import { ProviderMark } from "./providers.js";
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

function PricesButton({
  theme,
  onPress,
}: {
  readonly theme: PluginTheme;
  readonly onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel="Custom prices"
      onPress={onPress}
      hitSlop={6}
      style={{ padding: 6, borderRadius: 6 }}
    >
      <Icon name="Tag" size={16} color={theme.colors.foregroundMuted} />
    </Pressable>
  );
}

function useLimitsData(onLimits: boolean) {
  const readLimits = limitsReader(usePaseo());
  const queryClient = useQueryClient();
  // Read the reports Paseo has already captured, as its own app does: from the host's cache, and
  // each report as it arrives where the app streams them.
  const limitsKey = ["usage-reports"] as const;
  const fetchLimits = (read: LimitsReader, forceRefresh: boolean) =>
    read(forceRefresh, (partial) => queryClient.setQueryData(limitsKey, partial));
  const limits = useQuery({
    queryKey: limitsKey,
    queryFn: readLimits ? () => fetchLimits(readLimits, false) : skipToken,
    staleTime: 60_000,
    gcTime: KEEP_MS,
    enabled: onLimits,
  });
  const refreshLimits = useMutation({
    mutationFn: (read: LimitsReader) => fetchLimits(read, true),
    onSuccess: (data) => queryClient.setQueryData(limitsKey, data),
  });
  // Banked resets come from this plugin's daemon; the limits show without them while they load.
  const listCredits = useRpc(listResetCredits);
  const credits = useQuery({
    queryKey: ["reset-credits"],
    queryFn: () => listCredits({}),
    staleTime: 60_000,
    gcTime: KEEP_MS,
    enabled: onLimits && Boolean(readLimits),
  });
  return {
    unavailable: !readLimits,
    limits: limits.data,
    credits: credits.data,
    refreshing: limits.isFetching || refreshLimits.isPending || credits.isFetching,
    error: limits.error ?? refreshLimits.error,
    refresh: () => {
      if (!readLimits) return;
      refreshLimits.mutate(readLimits);
      void credits.refetch();
    },
  };
}

function useUsageData(
  host: PluginScreenProps["host"],
  tab: UsageTab,
  range: UsageRange,
  timeZone: string,
  hidden: ReadonlySet<string>,
) {
  const onLimits = tab === "limits";
  const usage = useMachineUsage(host, range, timeZone, !onLimits, hidden);
  const limits = useLimitsData(onLimits);
  return {
    usage: usage.usage,
    machines: usage,
    limitsUnavailable: onLimits && limits.unavailable,
    limits: limits.limits,
    credits: limits.credits,
    stale: usage.stale,
    refreshing: onLimits ? limits.refreshing : usage.refreshing,
    error: onLimits ? limits.error : usage.error,
    refresh: onLimits ? limits.refresh : usage.refresh,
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
  shown,
  onSetPrice,
}: ContentProps & {
  /** Which machines the figures cover, or which host the limits come from, one fact per line. */
  readonly caption: readonly string[] | null;
}) {
  const content = (
    <ScreenContent
      theme={theme}
      compact={compact}
      tab={tab}
      visible={visible}
      data={data}
      shown={shown}
      onSetPrice={onSetPrice}
    />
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

interface ContentProps {
  readonly theme: PluginTheme;
  readonly compact: boolean;
  readonly tab: UsageTab;
  readonly visible: ReadonlySet<UsageProvider>;
  readonly data: UsageData;
  /** The machines the machine filter leaves selected. */
  readonly shown: readonly HostUsage[];
  readonly onSetPrice: (model?: string) => void;
}

function ScreenContent({ theme, compact, tab, visible, data, shown, onSetPrice }: ContentProps) {
  const overview = useMemo(
    () =>
      data.usage ? summarizeUsage(data.usage.summary, data.usage.request.periods, visible) : null,
    [data.usage, visible],
  );
  const notices = useMemo(
    () =>
      data.usage ? [...usageNotices(data.usage.summary, visible), ...overrideNotices(shown)] : [],
    [data.usage, visible, shown],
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
        onSetPrice={onSetPrice}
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
  const [editor, setEditor] = useState<{ model?: string } | null>(null);
  const timeZone = useMemo(localTimeZone, []);
  const data = useUsageData(host, tab, range, timeZone, hidden);
  const { hosts, merged } = data.machines;
  const shown = useMemo(
    () => hosts.filter((entry) => !hidden.has(entry.serverId)),
    [hosts, hidden],
  );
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
    : machineNotice(shown, merged, timeZone);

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
  const refreshButton = data.limitsUnavailable ? null : (
    <RefreshButton theme={theme} busy={data.refreshing} onPress={data.refresh} />
  );
  const refresh = onLimits ? (
    refreshButton
  ) : (
    <View style={{ flexDirection: "row", alignItems: "center" }}>
      <PricesButton theme={theme} onPress={() => setEditor({})} />
      {refreshButton}
    </View>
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
            shown={shown}
            onSetPrice={(model) => setEditor(model === undefined ? {} : { model })}
          />
        </View>
      </ScrollView>
      {editor ? (
        <PriceEditor
          theme={theme}
          hosts={shown}
          localServerId={host.id}
          initialModel={editor.model}
          onClose={() => setEditor(null)}
        />
      ) : null}
    </View>
  );
}
