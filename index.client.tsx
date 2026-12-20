import type { PluginClientContext } from "@getpaseo/plugin/client";
import { HistorySettingsScreen } from "./client/HistorySettings.js";
import { UsageAccessSettingsScreen } from "./client/UsageAccessSettingsScreen.js";
import { UsageFilterSettingsScreen } from "./client/UsageFilterSettingsScreen.js";
import { UsageScreen } from "./client/UsageScreen.js";
import { USAGE_SCREEN_ID, UsageSidebarItem } from "./client/UsageSidebarItem.js";

export default function contribute(client: PluginClientContext) {
  const cleanups = [
    client.addScreen({ id: USAGE_SCREEN_ID, title: "Usage", Component: UsageScreen }),
    client.addSidebarFooterItem({ id: "usage", title: "Token Tally", Component: UsageSidebarItem }),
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
      keywords: ["token", "tokens", "cost", "usage", "provider", "spend", "price"],
    }),
  ];
  return () => {
    for (const cleanup of cleanups) cleanup();
  };
}
