import { type PluginSidebarItemProps } from "@getpaseo/plugin/client";
import { SidebarRow } from "@getpaseo/plugin/client/ui";

export const USAGE_SCREEN_ID = "usage";

/** Paseo 0.21.5 ships its own "Usage" sidebar item, so name this row after the plugin. */
export function UsageSidebarItem({ currentScreen, openScreen }: PluginSidebarItemProps) {
  return (
    <SidebarRow
      icon="ChartArea"
      label="Token Tally"
      active={currentScreen?.screenId === USAGE_SCREEN_ID}
      onPress={() => openScreen({ screenId: USAGE_SCREEN_ID })}
    />
  );
}
