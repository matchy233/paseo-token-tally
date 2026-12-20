import type { PluginSidebarItemProps } from "@getpaseo/plugin/client";
import { SidebarRow } from "@getpaseo/plugin/client/ui";

export const USAGE_SCREEN_ID = "usage";

/** Distinct sidebar label so Token Tally does not duplicate Paseo's built-in Usage entry. */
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
