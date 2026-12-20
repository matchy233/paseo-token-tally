import type { PluginTheme } from "@getpaseo/plugin";
import { View } from "react-native";
import type { UsageResolution } from "../shared/usage.js";
import type { UsageMetric, UsageOverview } from "./aggregate.js";
import type { ProjectRow } from "./breakdown.js";
import { ModelBreakdownTable } from "./BreakdownTables.js";
import { Dialog, DialogPanel } from "./Dialog.js";
import { formatCount, formatPercent } from "./format.js";
import { isAllUnpriced, projectStats } from "./modelDetails.js";
import { space } from "./scale.js";
import { Section } from "./ui.js";
import type { ChartStyle } from "./chart.js";
import { UsageChart } from "./UsageChart.js";
import { UsageStats, UsageTypeBars } from "./UsageDialogSections.js";

export interface ProjectDialogProps {
  readonly theme: PluginTheme;
  readonly compact: boolean;
  readonly project: ProjectRow;
  readonly usage: UsageOverview;
  readonly metric: UsageMetric;
  readonly resolution: UsageResolution;
  readonly chartStyle?: ChartStyle;
  readonly multiHost: boolean;
  readonly onClose: () => void;
}

const countUnit = (count: number, one: string, many: string) =>
  `${formatCount(count)} ${count === 1 ? one : many}`;

function projectDescription(
  project: ProjectRow,
  allUnpriced: boolean,
  multiHost: boolean,
): string {
  const sharePart = allUnpriced
    ? `${formatPercent(project.tokenShare)} of tokens`
    : `${formatPercent(project.costShare)} of cost`;
  const sessionsPart =
    project.sessions === null ? null : countUnit(project.sessions, "session", "sessions");
  const machinesPart =
    multiHost && project.machines.length > 0
      ? countUnit(project.machines.length, "machine", "machines")
      : null;
  return [sharePart, sessionsPart, machinesPart].filter(Boolean).join(" \u00b7 ");
}

export function ProjectDialog({
  theme,
  compact,
  project,
  usage,
  metric,
  resolution,
  chartStyle,
  multiHost,
  onClose,
}: ProjectDialogProps) {
  const allUnpriced = isAllUnpriced(usage);
  return (
    <Dialog
      theme={theme}
      title={project.name}
      description={projectDescription(project, allUnpriced, multiHost)}
      maxWidth={768}
      overlayFrom={640}
      onClose={onClose}
    >
      <DialogPanel>
        <View style={{ gap: space(8) }}>
          <UsageStats theme={theme} compact={compact} stats={projectStats(usage)} />
          <UsageChart
            theme={theme}
            periods={usage.periods}
            providers={usage.providers.map((entry) => entry.provider)}
            metric={allUnpriced ? "tokens" : metric}
            resolution={resolution}
            chartStyle={chartStyle}
            widthCacheKey="usage-chart-project-dialog"
          />
          <UsageTypeBars
            theme={theme}
            compact={compact}
            usage={usage}
            unpriced={allUnpriced}
          />
          <Section theme={theme} title="Models" gap={space(2)}>
            <ModelBreakdownTable
              theme={theme}
              compact={compact}
              metric={metric}
              models={usage.models}
            />
          </Section>
        </View>
      </DialogPanel>
    </Dialog>
  );
}
