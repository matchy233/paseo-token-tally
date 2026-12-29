import type { PluginTheme } from "@getpaseo/plugin";
import type { HostUsage } from "./hosts.js";
import { hostStatusText } from "./machines.js";
import type { ScreenFilter } from "./screenFilter.js";
import { ChoiceFilter } from "./FilterBar.js";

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
  return (
    <ChoiceFilter
      theme={theme}
      filter={filter}
      onChange={onChange}
      dimension="machines"
      choices={hosts.map((host) => ({
        value: host.serverId,
        label: host.label,
        detail: hostStatusText(host, timeZone),
      }))}
      footer={{ label: "Model prices", icon: "SlidersHorizontal", onPress: onOpenModelPrices }}
    />
  );
}
