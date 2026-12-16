// Ported from T3 Code (MIT, Copyright (c) 2026 T3 Tools Inc.)
// Source: the `priceTargetsAtom` of apps/web/src/components/usage/UsagePriceOverrides.tsx: which
// machines the price table can write, and what each one holds.
import type { PriceSettings } from "../shared/priceSettings.js";
import type { HostUsage } from "./hosts.js";
import { hostStatusText } from "./machines.js";
import { english, type Translate } from "./translations.js";
import type { PriceSettingsReadResult } from "./priceSettings.js";
import type { InvalidMachine } from "./settingsApi.js";

export interface PriceTarget {
  readonly serverId: string;
  readonly label: string;
  /** Why this machine cannot take a write now, or null. */
  readonly unavailable: string | null;
}

function unwritable(host: HostUsage, t: Translate): string | null {
  return host.state === "ok" || host.state === "loading" || host.state === "failed"
    ? null
    : hostStatusText(host, "UTC", t);
}

/** `hosts` are the machines of the usage screen, in display order. */
export function priceTargets(
  hosts: readonly HostUsage[],
  reachable: (serverId: string) => boolean,
  t: Translate = english,
): PriceTarget[] {
  return hosts
    .filter((host) => reachable(host.serverId))
    .map((host) => ({
      serverId: host.serverId,
      label: host.label,
      unavailable: unwritable(host, t),
    }));
}

export interface MachineSettings {
  readonly serverId: string;
  readonly label: string;
  readonly settings: PriceSettings;
}

/** One line per shown machine that ignored its custom prices; see `PricingInfo.overridesError`. */
export function overrideNotices(
  hosts: readonly HostUsage[],
  t: Translate = english,
): string[] {
  return hosts.flatMap((host) => {
    const error = host.summary?.pricing.overridesError;
    if (error === undefined) return [];
    return hosts.length > 1
      ? [t("prices.overridesIgnored", { machine: host.label, error })]
      : [t("prices.overridesIgnoredOne", { error })];
  });
}

/** Why a machine's saved prices are missing from the list, or null. */
export function readProblem(
  target: PriceTarget,
  read: PriceSettingsReadResult | undefined,
  error: unknown,
  t: Translate = english,
): string | null {
  if (error) {
    return t("prices.couldNotRead", { machine: target.label, error: String(error) });
  }
  if (read?.status === "error") {
    return t("prices.couldNotRead", { machine: target.label, error: read.error });
  }
  if (read?.status === "invalid") {
    return t("prices.storedInvalid", { machine: target.label, error: read.error });
  }
  return null;
}

export interface MachineRead {
  readonly data: PriceSettingsReadResult | undefined;
  readonly error: unknown;
  readonly isLoading: boolean;
}

/** `reads` follow `targets` index for index. */
export function machineReads(targets: readonly PriceTarget[], reads: readonly MachineRead[]) {
  const machines: MachineSettings[] = [];
  const problems: string[] = [];
  const invalid: InvalidMachine[] = [];
  reads.forEach((read, index) => {
    const { serverId, label } = targets[index]!;
    if (read.data?.status === "ready")
      machines.push({ serverId, label, settings: read.data.values });
    if (read.data?.status === "invalid") {
      invalid.push({ serverId, label, revision: read.data.revision });
    }
    const problem = readProblem(targets[index]!, read.data, read.error);
    if (problem) problems.push(problem);
  });
  return { machines, problems, invalid, loading: reads.some((read) => read.isLoading) };
}
