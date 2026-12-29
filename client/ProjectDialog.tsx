import type { PluginTheme } from "@getpaseo/plugin";
import { Icon } from "@getpaseo/plugin/client/ui";
import { Pressable, Text, View } from "react-native";
import type { UsageResolution } from "../shared/usage.js";
import { metricValue, type UsageMetric, type UsageOverview } from "./aggregate.js";
import type { ProjectRow } from "./breakdown.js";
import { ModelBreakdownTable } from "./BreakdownTables.js";
import { Dialog, DialogPanel } from "./Dialog.js";
import type { ProjectAgentRow } from "./figures.js";
import { formatCount, formatMetric, formatPercent, formatTokens, formatUsd } from "./format.js";
import { isAllUnpriced, projectStats } from "./modelDetails.js";
import { ProviderMark } from "./providers.js";
import { GAP, ICON, RADIUS, roles, space, TABULAR, TEXT, WEIGHT } from "./scale.js";
import { HoverRow, Section, textStyles } from "./ui.js";
import type { ChartStyle } from "./chart.js";
import { UsageChart } from "./UsageChart.js";
import { UsageStats, UsageTypeBars } from "./UsageDialogSections.js";

const MAX_PROJECT_AGENTS = 8;

export interface ProjectDialogProps {
  readonly theme: PluginTheme;
  readonly compact: boolean;
  readonly project: ProjectRow;
  readonly usage: UsageOverview;
  readonly agents?: readonly ProjectAgentRow[];
  readonly metric: UsageMetric;
  readonly resolution: UsageResolution;
  readonly chartStyle?: ChartStyle;
  readonly multiHost: boolean;
  readonly onOpenAgent?: (agentId: string) => void;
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

function ProjectAgentsList({
  theme,
  agents,
  metric,
  onOpenAgent,
}: {
  readonly theme: PluginTheme;
  readonly agents: readonly ProjectAgentRow[];
  readonly metric: UsageMetric;
  readonly onOpenAgent?: (agentId: string) => void;
}) {
  const role = roles(theme);
  const text = textStyles(theme);
  const shown = agents.slice(0, MAX_PROJECT_AGENTS);
  const hiddenCount = agents.length - shown.length;
  return (
    <View style={{ gap: 0 }}>
      {shown.map((agent, index) => {
        const label = agent.title?.trim() || agent.agentId;
        const primary = formatMetric(metric, metricValue(agent, metric));
        const secondary =
          metric === "cost" ? formatTokens(agent.totalTokens) : formatUsd(agent.costUsd);
        const rowStyle = {
          flexDirection: "row" as const,
          alignItems: "center" as const,
          justifyContent: "space-between" as const,
          gap: GAP.group,
          paddingHorizontal: space(2),
          paddingVertical: space(2),
          borderBottomWidth: index < shown.length - 1 ? 1 : 0,
          borderBottomColor: role.border,
        };
        const content = (
          <>
            <View style={{ flexDirection: "row", alignItems: "center", gap: GAP.related, flex: 1, minWidth: 0 }}>
              <ProviderMark provider={agent.provider} size={ICON["3.5"]} theme={theme} />
              <Text
                numberOfLines={1}
                style={[text.body, { fontWeight: WEIGHT.medium, flexShrink: 1 }]}
              >
                {label}
              </Text>
              {agent.archived ? (
                <Text style={[text.label, { ...TEXT["2xs"], flexShrink: 0 }]}>Archived</Text>
              ) : null}
            </View>
            <View style={{ flexDirection: "row", alignItems: "center", gap: GAP.related, flexShrink: 0 }}>
              <View style={{ alignItems: "flex-end", gap: GAP.inline }}>
                <Text
                  style={[
                    text.body,
                    { fontWeight: WEIGHT.medium, fontVariant: TABULAR, color: role.foreground },
                  ]}
                >
                  {primary}
                </Text>
                <Text style={[text.label, { ...TEXT["2xs"], fontVariant: TABULAR }]}>
                  {secondary}
                </Text>
              </View>
              {onOpenAgent ? (
                <Icon name="ChevronRight" size={ICON["3"]} color={role.muted} />
              ) : null}
            </View>
          </>
        );
        if (onOpenAgent) {
          return (
            <HoverRow key={agent.key} theme={theme} style={{ borderRadius: RADIUS.md }}>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={`Open agent ${label}`}
                onPress={() => onOpenAgent(agent.agentId)}
                style={[rowStyle, { cursor: "pointer" }]}
              >
                {content}
              </Pressable>
            </HoverRow>
          );
        }
        return (
          <View key={agent.key} style={rowStyle}>
            {content}
          </View>
        );
      })}
      {hiddenCount > 0 ? (
        <Text style={[text.label, { paddingHorizontal: space(2), paddingTop: space(2) }]}>
          {`+${formatCount(hiddenCount)} more ${hiddenCount === 1 ? "agent" : "agents"}`}
        </Text>
      ) : null}
    </View>
  );
}

export function ProjectDialog({
  theme,
  compact,
  project,
  usage,
  agents,
  metric,
  resolution,
  chartStyle,
  multiHost,
  onOpenAgent,
  onClose,
}: ProjectDialogProps) {
  const allUnpriced = isAllUnpriced(usage);
  const displayMetric = allUnpriced ? "tokens" : metric;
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
        <View style={{ gap: GAP.spacious }}>
          <UsageStats theme={theme} compact={compact} stats={projectStats(usage)} />
          <UsageChart
            theme={theme}
            periods={usage.periods}
            providers={usage.providers.map((entry) => entry.provider)}
            metric={displayMetric}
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
          {agents && agents.length > 0 ? (
            <Section theme={theme} title="Agents" gap={space(2)}>
              <ProjectAgentsList
                theme={theme}
                agents={agents}
                metric={displayMetric}
                onOpenAgent={onOpenAgent}
              />
            </Section>
          ) : null}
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
