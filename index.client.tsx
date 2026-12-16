import type { PluginClientContext } from "@getpaseo/plugin/client";
import { UsageLimitsChatFooter, UsageLimitsTimelineRow } from "./client/AgentLimits.js";
import { DisplaySettingsScreen } from "./client/DisplaySettingsScreen.js";
import { HistorySettingsScreen } from "./client/HistorySettings.js";
import { UsageAccessSettingsScreen } from "./client/UsageAccessSettingsScreen.js";
import { UsageFilterSettingsScreen } from "./client/UsageFilterSettingsScreen.js";
import { UsageScreen } from "./client/UsageScreen.js";
import { UsageSourcesSettingsScreen } from "./client/UsageSourcesSettingsScreen.js";
import { USAGE_SCREEN_ID, UsageSidebarItem } from "./client/UsageSidebarItem.js";
import { knownProvider } from "./client/aggregate.js";
import {
  appendUsageLimitsRow,
  UsageLimitsRowData,
  USAGE_LIMITS_ROW_KIND,
  USAGE_LIMITS_ROW_VERSION,
} from "./shared/usageLimitsRow.js";

export default function contribute(client: PluginClientContext) {
  const cleanups = [
    client.addScreen({ id: USAGE_SCREEN_ID, title: "Usage", Component: UsageScreen }),
    client.addSidebarFooterItem({ id: "usage", title: "Token Tally", Component: UsageSidebarItem }),
    client.addChatFooterItem({ id: "usage-limits", Component: UsageLimitsChatFooter }),
    client.addTimelineRenderer({
      kind: USAGE_LIMITS_ROW_KIND,
      version: USAGE_LIMITS_ROW_VERSION,
      schema: UsageLimitsRowData,
      Component: UsageLimitsTimelineRow,
    }),
    client.addSettingsScreen({
      id: "history",
      title: "Usage history",
      icon: "History",
      Component: HistorySettingsScreen,
    }),
    client.addSettingsScreen({
      id: "access",
      title: "Usage access",
      icon: "ShieldCheck",
      Component: UsageAccessSettingsScreen,
    }),
    client.addSettingsScreen({
      id: "filter",
      title: "Model filter",
      icon: "ListFilter",
      Component: UsageFilterSettingsScreen,
    }),
    client.addSettingsScreen({
      id: "display",
      title: "Display",
      icon: "SlidersHorizontal",
      Component: DisplaySettingsScreen,
    }),
    client.addSettingsScreen({
      id: "providers",
      title: "Usage providers",
      icon: "Plug",
      Component: UsageSourcesSettingsScreen,
    }),
    client.addAction({
      id: "open",
      title: "Open usage",
      icon: "ChartArea",
      context: "global",
      run: ({ openScreen }) => openScreen({ screenId: USAGE_SCREEN_ID }),
    }),
    client.addKeybinding({ action: "open", combo: "Mod+U" }),
    client.addCommandCenterItem({
      id: "open-usage",
      action: "open",
      keywords: ["token", "tokens", "cost", "usage", "provider", "spend", "price", "limits", "quota"],
    }),
    client.addSlashCommand({
      name: "usage-limits",
      description: "View the current model's usage limits",
      argumentHint: "",
      context: "agent",
      onSubmit: async ({ agent, openScreen, rpc }) => {
        const provider = knownProvider(agent.provider);
        const result = await rpc(appendUsageLimitsRow, {
          agentId: agent.id,
          provider,
          model: agent.model,
        });
        if (result.status === "needsAccess") {
          openScreen({
            screenId: USAGE_SCREEN_ID,
            params: {
              tab: "limits",
              ...(provider ? { provider } : {}),
              ...(agent.model ? { model: agent.model } : {}),
            },
          });
        }
      },
    }),
  ];
  return () => {
    for (const cleanup of cleanups) cleanup();
  };
}
