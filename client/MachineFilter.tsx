import type { PluginTheme } from "@getpaseo/plugin";
import type { HostUsage } from "./hosts.js";
import { hostStatusText } from "./machines.js";
import {
  allShown,
  filterLabel,
  isShown,
  type ScreenFilter,
  showAll,
  showValue,
  valueLabel,
} from "./screenFilter.js";
import { useT } from "./messages.js";
import { FilterMenu } from "./ui.js";

export function MachineFilter({
  theme,
  hosts,
  filter,
  timeZone,
  onChange,
  onOpenModelPrices,
}: {
  readonly theme: PluginTheme;
  readonly hosts: readonly HostUsage[];
  readonly filter: ScreenFilter;
  readonly timeZone: string;
  readonly onChange: (next: ScreenFilter) => void;
  readonly onOpenModelPrices: () => void;
}) {
  const { t } = useT();
  const serverIds = hosts.map((host) => host.serverId);
  const all = allShown(filter, "machines", serverIds);
  const labelOf = (_: string, value: string) => valueLabel("machines", value, hosts, undefined);
  return (
    <FilterMenu
      theme={theme}
      label={filterLabel("machines", serverIds, filter.machines, labelOf, t)}
      accessibilityLabel={t("filters.machines")}
      all={{
        label: t("common.allMachines"),
        checked: all,
        onPress: () => onChange(showAll(filter, "machines", serverIds, !all)),
      }}
      options={hosts.map((host) => {
        const shown = isShown(filter, "machines", host.serverId);
        return {
          key: host.serverId,
          label: host.label,
          checked: shown,
          onPress: () => onChange(showValue(filter, "machines", host.serverId, !shown)),
          detail: hostStatusText(host, timeZone, t),
        };
      })}
      footer={{ label: t("filters.prices"), icon: "SlidersHorizontal", onPress: onOpenModelPrices }}
    />
  );
}
