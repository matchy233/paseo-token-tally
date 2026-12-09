// FORK: the Paseo fork's app supplies these SDK members to plugin bundles; the official app does
// not, and its published SDK types do not declare them. Every read of a fork-only member goes
// through this file, so the plugin typechecks against the official SDK and degrades at runtime.
import * as client from "@getpaseo/plugin/client";
import type { PluginPaseoApi } from "@getpaseo/plugin/client";
import * as ui from "@getpaseo/plugin/client/ui";
import type { ComponentType, ReactElement, ReactNode } from "react";
import type { StyleProp, ViewStyle } from "react-native";
import type { ZodType, input, output } from "zod";

/** One provider account as the official `providers.listUsage()` answers it. */
export type ProviderUsageReading = Awaited<
  ReturnType<PluginPaseoApi["providers"]["listUsage"]>
>["providers"][number];
export type UsageWindowReading = ProviderUsageReading["windows"][number];
export type UsageDetailReading = NonNullable<ProviderUsageReading["details"]>[number];
export type UsageBalanceReading = NonNullable<ProviderUsageReading["balances"]>[number];

export type UsageProblem =
  | { kind: "expired"; expiresAt: string; refreshedBy?: string }
  | { kind: "rejected"; status: number; refreshedBy?: string }
  | { kind: "no_quota"; detail: string };

export type UsageReport =
  | {
      status: "available";
      planLabel?: string;
      observedAt?: string;
      windows: UsageWindowReading[];
      balances?: UsageBalanceReading[];
      details?: UsageDetailReading[];
    }
  | { status: "unavailable"; problem: UsageProblem }
  | { status: "error"; error: string };

/** One account of one usage source, as the fork's `usage.listReports` streams it. */
export interface UsageReportEntry {
  id: string;
  account: { label?: string };
  fetchedAt: string;
  sourceId: string;
  sourceLabel: string;
  icon?: string;
  report: UsageReport;
  /** The latest read that succeeded, kept while `report` is a failure. */
  lastSuccessful?: { fetchedAt: string; report: Extract<UsageReport, { status: "available" }> };
}

export interface UsageReportsApi {
  listReports(
    options?: { forceRefresh?: boolean },
    onReport?: (report: UsageReportEntry) => void,
  ): Promise<{ requestId: string; reports: UsageReportEntry[] }>;
}

export function usageReportsApi(paseo: Partial<PluginPaseoApi>): UsageReportsApi | undefined {
  return (paseo as { usage?: UsageReportsApi }).usage;
}

type PluginRpcContract<In extends ZodType, Out extends ZodType> = {
  readonly name: string;
  readonly input: In;
  readonly output: Out;
};

export type HostRpc = <In extends ZodType, Out extends ZodType>(
  contract: PluginRpcContract<In, Out>,
  input: input<In>,
) => Promise<output<Out>>;

export const getPluginRpc = (
  client as typeof client & { getPluginRpc?: (serverId: string) => HostRpc }
).getPluginRpc;

export interface DraggableListProps<Item> {
  data: readonly Item[];
  keyExtractor(item: Item, index: number): string;
  renderItem(info: { item: Item; index: number; isActive: boolean }): ReactElement;
  onDragEnd(data: Item[], movedKey: string): void;
  testID?: string;
}
export type DraggableListComponent = <Item>(props: DraggableListProps<Item>) => ReactElement;
export type DraggableListHandleComponent = ComponentType<{
  accessibilityLabel: string;
  style?: StyleProp<ViewStyle>;
  testID?: string;
  children: ReactNode;
}>;

const forkUi = ui as typeof ui & {
  DraggableList?: DraggableListComponent;
  DraggableListHandle?: DraggableListHandleComponent;
};
export const DraggableList = forkUi.DraggableList;
export const DraggableListHandle = forkUi.DraggableListHandle;
