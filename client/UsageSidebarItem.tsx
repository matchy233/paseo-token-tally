import { type PluginSidebarItemProps, usePaseo } from "@getpaseo/plugin/client";
import { SidebarRow } from "@getpaseo/plugin/client/ui";
import { usageReportsApi } from "./forkSdk.js";
import { useT } from "./messages.js";

export const USAGE_SCREEN_ID = "usage";

/** Until the fork routes its Usage icon to `token-tally` instead of built-in `cost-usage`, show a distinct sidebar row on fork hosts. */
export function UsageSidebarItem({ currentScreen, openScreen }: PluginSidebarItemProps) {
  const { t } = useT();
  const label = usageReportsApi(usePaseo()) ? "Token Tally" : t("app.sidebarTitle");
  return (
    <SidebarRow
      icon="ChartArea"
      label={label}
      active={currentScreen?.screenId === USAGE_SCREEN_ID}
      onPress={() => openScreen({ screenId: USAGE_SCREEN_ID })}
    />
  );
}
