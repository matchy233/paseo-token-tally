import type { PluginClientContext } from "@getpaseo/plugin/client";
import { HistorySettingsScreen } from "./client/HistorySettings.js";
import { messages } from "./client/messages.js";
import { UsageScreen } from "./client/UsageScreen.js";
import { USAGE_SCREEN_ID, UsageSidebarItem } from "./client/UsageSidebarItem.js";

export default function contribute(client: PluginClientContext) {
  const cleanups = [
    client.addScreen({
      id: USAGE_SCREEN_ID,
      title: messages.message("app.title"),
      Component: UsageScreen,
    }),
    client.addSidebarFooterItem({
      id: "usage",
      title: messages.message("app.sidebarTitle"),
      Component: UsageSidebarItem,
    }),
    client.addSettingsScreen({
      id: "history",
      title: messages.message("app.historyTitle"),
      icon: "History",
      Component: HistorySettingsScreen,
    }),
    client.addCommandCenterItem({
      id: "open-usage",
      title: messages.message("app.openUsage"),
      icon: "ChartArea",
      keywords: ["token", "tokens", "cost", "usage", "provider", "spend", "price", "limits", "quota"],
      context: "global",
      onSelect: ({ openScreen }) => openScreen({ screenId: USAGE_SCREEN_ID }),
    }),
  ];
  return () => {
    for (const cleanup of cleanups) cleanup();
  };
}
