import type { PluginClientContext } from "@getpaseo/plugin/client";
import { AGENT_USAGE_PANEL_ID, AgentUsagePanel } from "./client/AgentUsagePanel.js";
import { HistorySettingsScreen } from "./client/HistorySettingsScreen.js";
import { UsageScreen } from "./client/UsageScreen.js";
import { USAGE_SCREEN_ID, UsageSidebarItem } from "./client/UsageSidebarItem.js";
import { withPluginUsageBackend } from "./client/PluginUsageBackend.js";

const PluginUsageScreen = withPluginUsageBackend(UsageScreen);
const PluginHistorySettingsScreen = withPluginUsageBackend(HistorySettingsScreen);

export default function contribute(client: PluginClientContext) {
  const cleanups = [
    client.addScreen({ id: USAGE_SCREEN_ID, title: "Usage", Component: PluginUsageScreen }),
    client.addSidebarFooterItem({
      id: "usage",
      title: "Token Tally",
      Component: UsageSidebarItem,
    }),
    client.addSettingsScreen({
      id: "history",
      title: "Usage history",
      icon: "History",
      Component: PluginHistorySettingsScreen,
    }),
    client.addCommandCenterItem({
      id: "open-usage",
      title: "Open usage",
      icon: "ChartArea",
      keywords: [
        "token",
        "tokens",
        "cost",
        "usage",
        "provider",
        "spend",
        "price",
        "limits",
        "quota",
      ],
      context: "global",
      onSelect: ({ openScreen }) => openScreen({ screenId: USAGE_SCREEN_ID }),
    }),
    client.addAgentPanel({
      id: AGENT_USAGE_PANEL_ID,
      title: "Agent usage",
      icon: "Gauge",
      Component: AgentUsagePanel,
    }),
    client.addCommandCenterItem({
      id: "open-agent-usage",
      title: "Open agent usage",
      icon: "Gauge",
      keywords: ["token", "tokens", "cost", "usage", "context", "session"],
      context: "agent",
      onSelect: ({ agent, workspaceLayout }) => {
        workspaceLayout.open({ panelId: AGENT_USAGE_PANEL_ID, params: { agentId: agent.id } });
      },
    }),
  ];
  return () => {
    for (const cleanup of cleanups) cleanup();
  };
}
