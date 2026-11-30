import type { PluginClientContext } from "@getpaseo/plugin/client";
import { UsageScreen } from "./client/UsageScreen.js";

// The sidebar's Usage icon opens this screen in a dialog, so the plugin adds no sidebar row of
// its own; the command center item opens the same screen as a page.
export default function contribute(client: PluginClientContext) {
  const cleanups = [
    client.addScreen({ id: "usage", title: "Usage", Component: UsageScreen }),
    client.addCommandCenterItem({
      id: "open-usage",
      title: "Open usage",
      icon: "ChartArea",
      keywords: ["token", "tokens", "cost", "usage", "provider", "spend", "price", "limits", "quota"],
      context: "global",
      onSelect: ({ openScreen }) => openScreen({ screenId: "usage" }),
    }),
  ];
  return () => {
    for (const cleanup of cleanups) cleanup();
  };
}
