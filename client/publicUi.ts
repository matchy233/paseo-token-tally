// Pure presentational T3-style UI components and design tokens for external Web dashboards
// (e.g., via react-native-web + a lightweight shim for @getpaseo/plugin/client/ui).
export { ActivityBreakdownTable, ActivityKindSummary } from "./ActivityBreakdown.js";
export { BreakdownDonut, type DonutNoun } from "./BreakdownDonut.js";
export { ModelBreakdownTable, ProjectTable } from "./BreakdownTables.js";
export { DateRangePicker } from "./DateRangePicker.js";
export { DaypartEditor } from "./DaypartEditor.js";
export { FilterBar } from "./FilterBar.js";
export { MachineFilter } from "./MachineFilter.js";
export { ModelDialog } from "./ModelDialog.js";
export { Pager } from "./Pager.js";
export { PlanUsageHistoryChart } from "./PlanUsageHistoryChart.js";
export { ProjectDialog } from "./ProjectDialog.js";
export { ShareBar } from "./ShareBar.js";
export { TimeBarChart, weekdayBarColor, type TimeBarRow } from "./TimeBarChart.js";
export { SeriesChart, type SeriesChartEntry, UsageChart } from "./UsageChart.js";
export { UsageOverview } from "./UsageOverview.js";
export { UsageRangeControl } from "./UsageRangeControl.js";
export { UsageScreen } from "./UsageScreen.js";
export { type RpcCall, type UsageBackend, UsageBackendContext } from "./usageBackend.js";
export type { LimitsReader, LimitsReading } from "./limitsReader.js";
export type { SettingsTransport } from "./settingsApi.js";
export { ChangeNote, HoverRow, Section, Segmented, textStyles, type SegmentOption } from "./ui.js";

export * from "./activity.js";
export * from "./aggregate.js";
export { byAmount, rankRows, type BreakdownAmount } from "./amounts.js";
export {
  projectBreakdown,
  sessionsKnown,
  type BreakdownSource,
  type MachineAmount,
  type ProjectRow,
} from "./breakdown.js";
export {
  changeBetween,
  changeLabel,
  comparison,
  earlierSpan,
  formatChange,
  missingUsageNote,
  modelChange,
  overviewChange,
  retentionNote,
  retentionShortfall,
  rowChange,
  type Change,
  type ComparedChange,
  type ComparedRows,
  type Comparison,
  type RetentionSetting,
} from "./comparison.js";
export * from "./dayparts.js";
export * from "./donut.js";
export * from "./format.js";
export * from "./glass.js";
export * from "./providers.js";
export * from "./quotaChart.js";
export * from "./quotaSnapshots.js";
export * from "./responsive.js";
export * from "./scale.js";
export * from "./screenFilter.js";
export * from "./weekday.js";
export * from "./window.js";
