import type { PluginTheme } from "@getpaseo/plugin";
import {
  useAgent,
  useSettings,
  type PluginChatFooterItemProps,
  type PluginTimelineItemProps,
} from "@getpaseo/plugin/client";
import { useMemo } from "react";
import { Text } from "react-native";
import { displaySettings } from "../shared/displaySettings.js";
import { usageAccessSettings } from "../shared/usageAccessSettings.js";
import type { UsageProvider } from "../shared/usage.js";
import type { UsageLimitsRowData } from "../shared/usageLimitsRow.js";
import { ALL_PROVIDERS, knownProvider, PROVIDER_LABELS, PROVIDER_ORDER } from "./aggregate.js";
import { CompactLimitsCard, useMinuteNow } from "./CompactLimitsCard.js";
import { limitsModel } from "./limitCards.js";
import { USAGE_SCREEN_ID } from "./UsageSidebarItem.js";
import { useLimitsData } from "./useLimitsData.js";

type LimitHost = { readonly id: string; readonly label: string };

function useAgentLimits(
  host: LimitHost,
  provider: UsageProvider | null,
  requireDisplayToggle: boolean,
) {
  const display = useSettings(displaySettings);
  const access = useSettings(usageAccessSettings);
  const displayEnabled =
    !requireDisplayToggle ||
    (display.status === "ready" && display.values.threadDetailsUsageLimits);
  const answered = access.status === "ready" && access.values.answered;
  const allowed =
    answered &&
    access.status === "ready" &&
    (provider === null || access.values.allowed[provider]);
  const accessKey =
    access.status === "ready" && access.values.answered
      ? PROVIDER_ORDER.filter((entry) => access.values.allowed[entry]).join(",")
      : "";
  const canRead = displayEnabled && answered && allowed;
  const data = useLimitsData(host, canRead, canRead, accessKey);
  const now = useMinuteNow();
  const model = useMemo(() => {
    const limits = data.limits;
    if (!limits) return null;
    const providers = limits.providers.filter((usage) => {
      const onHost = usage.hostId === undefined || usage.hostId === host.id;
      const matches =
        provider === null ||
        knownProvider(usage.providerId) === provider ||
        usage.providerId === provider;
      return onHost && matches;
    });
    const visible: ReadonlySet<UsageProvider> =
      provider === null ? ALL_PROVIDERS : new Set([provider]);
    return {
      providerCount: providers.length,
      ...limitsModel(providers, visible, now, data.credits, data.logins),
    };
  }, [data.limits, data.credits, data.logins, host.id, provider, now]);
  const quotas = (data.quotas ?? []).filter(
    (source) => source.hostId === undefined || source.hostId === host.id,
  );
  return {
    access,
    displayEnabled,
    answered,
    allowed,
    canRead,
    model,
    quotas,
    hasData: model !== null && (model.providerCount > 0 || quotas.length > 0),
    now,
    showUsed: display.status === "ready" ? display.values.showUsedPercentages : false,
  };
}

function SetupCard({
  theme,
  title,
  subtitle,
  trailing,
  onPress,
}: {
  readonly theme: PluginTheme;
  readonly title: string;
  readonly subtitle: string;
  readonly trailing?: string;
  readonly onPress?: () => void;
}) {
  return (
    <CompactLimitsCard
      theme={theme}
      title={title}
      subtitle={subtitle}
      pools={[]}
      balances={[]}
      problems={[]}
      now={Date.now()}
      showUsed={false}
      onPress={onPress}
      trailing={
        trailing ? <Text style={{ color: theme.colors.accent, fontSize: 12 }}>{trailing}</Text> : undefined
      }
    />
  );
}

export function UsageLimitsChatFooter({
  agentId,
  host,
  theme,
  openScreen,
}: PluginChatFooterItemProps) {
  const agentProvider = useAgent(agentId, (agent) => agent.provider);
  const agentModel = useAgent(agentId, (agent) => agent.model);
  const provider = agentProvider ? knownProvider(agentProvider) : null;
  const supported = agentProvider !== null && provider !== null;
  const state = useAgentLimits(host, supported ? provider : null, true);

  if (!state.displayEnabled || !supported) return null;
  const openLimits = () =>
    openScreen({
      screenId: USAGE_SCREEN_ID,
      params: {
        tab: "limits",
        ...(provider ? { provider } : {}),
        ...(agentModel ? { model: agentModel } : {}),
      },
    });
  if (!state.answered) {
    return (
      <SetupCard
        theme={theme}
        title="Usage limits"
        subtitle="Allow usage access to see this agent's limits."
        trailing="Set up"
        onPress={openLimits}
      />
    );
  }
  if (!state.allowed) {
    return (
      <SetupCard
        theme={theme}
        title={provider ? PROVIDER_LABELS[provider] : "Usage limits"}
        subtitle="Usage access is turned off for this agent."
        trailing="Open"
        onPress={openLimits}
      />
    );
  }
  if (!state.model) return null;
  if (state.model.empty && state.quotas.length === 0 && state.model.providerCount === 0) return null;
  return (
    <CompactLimitsCard
      theme={theme}
      title={provider ? PROVIDER_LABELS[provider] : "Usage limits"}
      subtitle={agentModel ?? null}
      pools={state.model.pools}
      balances={state.model.balances}
      problems={state.model.problems}
      notices={state.model.notices}
      quotas={state.quotas}
      now={state.now}
      showUsed={state.showUsed}
      onPress={openLimits}
      trailing={<Text style={{ color: theme.colors.accent, fontSize: 12 }}>Open usage</Text>}
    />
  );
}

/** The in-chat card appended by the `/usage-limits` slash command. */
export function UsageLimitsTimelineRow({
  item,
  host,
  theme,
}: PluginTimelineItemProps<UsageLimitsRowData>) {
  const provider = item.data.provider;
  const state = useAgentLimits(host, provider, false);
  const title = provider ? PROVIDER_LABELS[provider] : "Usage limits";
  const subtitle =
    item.data.model ??
    (state.answered && state.allowed ? null : "Usage access is not allowed for this provider.");
  if (!state.canRead) {
    return (
      <CompactLimitsCard
        theme={theme}
        title={title}
        subtitle="Allow usage access to see this model's limits."
        pools={[]}
        balances={[]}
        problems={[]}
        now={state.now}
        showUsed={state.showUsed}
      />
    );
  }
  if (!state.model) {
    return (
      <CompactLimitsCard
        theme={theme}
        title={title}
        subtitle={subtitle ?? "Loading usage limits…"}
        pools={[]}
        balances={[]}
        problems={[]}
        now={state.now}
        showUsed={state.showUsed}
      />
    );
  }
  return (
    <CompactLimitsCard
      theme={theme}
      title={title}
      subtitle={subtitle}
      pools={state.model.pools}
      balances={state.model.balances}
      problems={state.model.problems}
      notices={state.model.notices}
      quotas={state.quotas}
      now={state.now}
      showUsed={state.showUsed}
    />
  );
}
