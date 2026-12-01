import type { PluginClientContext } from "@getpaseo/plugin/client";
import { UsageScreen } from "./client/UsageScreen.js";
import { USAGE_SCREEN_ID, UsageSidebarItem } from "./client/UsageSidebarItem.js";

export default function contribute(client: PluginClientContext) {
  const cleanups = [
    client.addScreen({ id: USAGE_SCREEN_ID, title: "Usage", Component: UsageScreen }),
    client.addSidebarFooterItem({ id: "usage", title: "Usage", Component: UsageSidebarItem }),
    client.addCommandCenterItem({
      id: "open-usage",
      title: "Open usage",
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
