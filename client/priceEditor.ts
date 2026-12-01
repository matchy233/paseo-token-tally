// Ported from T3 Code (MIT, Copyright (c) 2026 T3 Tools Inc.)
// Source: the `priceTargetsAtom` of apps/web/src/components/usage/UsagePriceOverrides.tsx: which
// machines the price table can write, and what each one holds.
import type { PriceSettings } from "../shared/priceSettings.js";
import type { HostUsage } from "./hosts.js";
import { HOST_STATE_TEXT } from "./machines.js";
import type { PriceSettingsReadResult } from "./priceSettings.js";
import type { InvalidMachine } from "./settingsApi.js";

export interface PriceTarget {
  readonly serverId: string;
  readonly label: string;
  /** Why this machine cannot take a write now, or null. */
  readonly unavailable: string | null;
}

function unwritable(state: HostUsage["state"]): string | null {
  return state === "offline" || state === "not-installed" || state === "incompatible"
    ? HOST_STATE_TEXT[state]
    : null;
}

/** `hosts` are the machines of the usage screen, in display order. */
export function priceTargets(
  hosts: readonly HostUsage[],
  reachable: (serverId: string) => boolean,
): PriceTarget[] {
  return hosts
    .filter((host) => reachable(host.serverId))
    .map(({ serverId, label, state }) => ({ serverId, label, unavailable: unwritable(state) }));
}

export interface MachineSettings {
  readonly serverId: string;
  readonly label: string;
  readonly settings: PriceSettings;
}

/** One line per shown machine that ignored its custom prices; see `PricingInfo.overridesError`. */
export function overrideNotices(hosts: readonly HostUsage[]): string[] {
  return hosts.flatMap((host) => {
    const error = host.summary?.pricing.overridesError;
    if (error === undefined) return [];
    return hosts.length > 1
      ? [`${host.label} ignored its custom prices: ${error}`]
      : [`Custom prices ignored: ${error}`];
  });
}

/** Why a machine's saved prices are missing from the list, or null. */
export function readProblem(
  target: PriceTarget,
  read: PriceSettingsReadResult | undefined,
  error: unknown,
): string | null {
  if (error) return `${target.label}: could not read prices · ${String(error)}`;
  if (read?.status === "error") return `${target.label}: could not read prices · ${read.error}`;
  if (read?.status === "invalid") {
    return `${target.label}: stored prices are invalid · ${read.error}`;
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
