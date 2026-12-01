import { type PluginSidebarItemProps, usePaseo } from "@getpaseo/plugin/client";
import { SidebarRow } from "@getpaseo/plugin/client/ui";
import { usageReportsApi } from "./forkSdk.js";

export const USAGE_SCREEN_ID = "usage";

/** On the fork the host's own sidebar Usage icon opens this screen, so the row would be a second one. */
export function UsageSidebarItem({ currentScreen, openScreen }: PluginSidebarItemProps) {
  if (usageReportsApi(usePaseo())) return null;
  return (
    <SidebarRow
      icon="ChartArea"
      label="Usage"
      active={currentScreen?.screenId === USAGE_SCREEN_ID}
      onPress={() => openScreen({ screenId: USAGE_SCREEN_ID })}
    />
  );
}
