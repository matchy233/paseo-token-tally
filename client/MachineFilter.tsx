import type { PluginTheme } from "@getpaseo/plugin";
import type { HostUsage } from "./hosts.js";
import { hostStatusText, machineFilterLabel, toggleMachine } from "./machines.js";
import { FilterMenu } from "./ui.js";

const NONE_HIDDEN: ReadonlySet<string> = new Set();

export function MachineFilter({
  theme,
  hosts,
  hidden,
  timeZone,
  onChange,
}: {
  readonly theme: PluginTheme;
  readonly hosts: readonly HostUsage[];
  readonly hidden: ReadonlySet<string>;
  readonly timeZone: string;
  readonly onChange: (next: ReadonlySet<string>) => void;
}) {
  const serverIds = hosts.map((host) => host.serverId);
  return (
    <FilterMenu
      theme={theme}
      label={machineFilterLabel(hosts, hidden)}
      accessibilityLabel="Filter machines"
      all={{
        label: "All machines",
        checked: hosts.every((host) => !hidden.has(host.serverId)),
        onPress: () => onChange(NONE_HIDDEN),
      }}
      options={hosts.map((host) => ({
        key: host.serverId,
        label: host.label,
        checked: !hidden.has(host.serverId),
        onPress: () => onChange(toggleMachine(serverIds, hidden, host.serverId)),
        detail: hostStatusText(host, timeZone),
      }))}
    />
  );
}
