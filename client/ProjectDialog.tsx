import type { PluginTheme } from "@getpaseo/plugin";
import { View } from "react-native";
import type { UsageResolution } from "../shared/usage.js";
import type { UsageMetric, UsageOverview } from "./aggregate.js";
import type { ProjectRow } from "./breakdown.js";
import { ModelBreakdownTable } from "./BreakdownTables.js";
import { Dialog, DialogPanel } from "./Dialog.js";
import { formatPercent } from "./format.js";
import { useT } from "./messages.js";
import { isAllUnpriced, projectStats } from "./modelDetails.js";
import type { Translate } from "./translations.js";
import { space } from "./scale.js";
import { Section } from "./ui.js";
import { UsageChart } from "./UsageChart.js";
import { UsageStats, UsageTypeBars } from "./UsageDialogSections.js";
import type { ChartStyle } from "./usagePreferences.js";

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

function projectDescription(
  project: ProjectRow,
  allUnpriced: boolean,
  multiHost: boolean,
  t: Translate,
): string {
  const sharePart = allUnpriced
    ? t("dialog.tokenShare", { share: formatPercent(project.tokenShare) })
    : t("dialog.costShare", { share: formatPercent(project.costShare) });
  const sessionsPart =
    project.sessions === null ? null : t("dialog.sessions", { count: project.sessions });
  const machinesPart =
    multiHost && project.machines.length > 0
      ? t("format.machines", { count: project.machines.length })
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
  const { t } = useT();
  const allUnpriced = isAllUnpriced(usage);
  return (
    <Dialog
      theme={theme}
      title={project.name}
      description={projectDescription(project, allUnpriced, multiHost, t)}
      maxWidth={768}
      overlayFrom={640}
      onClose={onClose}
    >
      <DialogPanel>
        <View style={{ gap: space(8) }}>
          <UsageStats theme={theme} compact={compact} stats={projectStats(usage, t)} />
          <UsageChart
            theme={theme}
            periods={usage.periods}
            providers={usage.providers.map((entry) => entry.provider)}
            metric={allUnpriced ? "tokens" : metric}
            resolution={resolution}
            chartStyle={chartStyle}
          />
          <UsageTypeBars
            theme={theme}
            compact={compact}
            usage={usage}
            unpriced={allUnpriced}
          />
          <Section theme={theme} title={t("common.models")} gap={space(2)}>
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
