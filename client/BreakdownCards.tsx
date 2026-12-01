import type { PluginTheme } from "@getpaseo/plugin";
import { Icon } from "@getpaseo/plugin/client/ui";
import { type ReactNode, useState } from "react";
import { Pressable, Text, type TextStyle, View } from "react-native";
import { metricValue, type UsageMetric } from "./aggregate.js";
import {
  type AgentRow,
  type BreakdownAmount,
  type MachineAmount,
  type ProjectRow,
  rankRows,
} from "./breakdown.js";
import { formatCount, formatPercent, formatTokens, formatUsd } from "./format.js";
import { ProviderMark, providerColors } from "./providers.js";
import { HoverRow, Section, TABULAR, textStyles } from "./ui.js";

type AgentTarget = NonNullable<AgentRow["target"]>;
type CardDimension = "projects" | "agents";

export interface BreakdownCardsProps {
  readonly theme: PluginTheme;
  readonly compact: boolean;
  readonly metric: UsageMetric;
  readonly projects: readonly ProjectRow[];
  readonly agents: readonly AgentRow[];
  /** Whether rows name the machines they ran on; pointless when the screen reads one machine. */
  readonly showMachines: boolean;
  readonly machineLabel: (serverId: string) => string;
  readonly isKept: (dimension: CardDimension, value: string) => boolean;
  readonly onToggle: (dimension: CardDimension, value: string) => void;
  /** Present only when this Paseo app can open an agent, and then only for agents on `localServerId`. */
  readonly onOpenAgent?: (target: AgentTarget) => void;
  readonly localServerId: string;
}

const COLUMN = { index: 32, cost: 104, share: 80, tokens: 80 } as const;

const countLabel = (count: number, one: string, many: string) =>
  `${formatCount(count)} ${count === 1 ? one : many}`;

function detailLine(parts: readonly (string | null)[]): string {
  return parts.filter(Boolean).join(" · ");
}

function figureStyle(theme: PluginTheme, width: number, strong = false): TextStyle {
  return {
    ...textStyles(theme).body,
    width,
    textAlign: "right",
    color: strong ? theme.colors.foreground : theme.colors.foregroundMuted,
    fontVariant: TABULAR,
  };
}

function Figures({
  theme,
  compact,
  metric,
  amount,
}: {
  readonly theme: PluginTheme;
  readonly compact: boolean;
  readonly metric: UsageMetric;
  readonly amount: BreakdownAmount | MachineAmount;
}) {
  const share =
    "costShare" in amount ? (metric === "cost" ? amount.costShare : amount.tokenShare) : null;
  return (
    <>
      <Text style={figureStyle(theme, COLUMN.cost, true)}>{formatUsd(amount.costUsd)}</Text>
      {compact ? null : (
        <Text style={figureStyle(theme, COLUMN.share)}>
          {share === null ? "" : formatPercent(share)}
        </Text>
      )}
      <Text style={figureStyle(theme, COLUMN.tokens)}>{formatTokens(amount.totalTokens)}</Text>
    </>
  );
}

function TableHeader({
  theme,
  compact,
  name,
}: {
  readonly theme: PluginTheme;
  readonly compact: boolean;
  readonly name: string;
}) {
  const cell = (width: number | undefined, align: "left" | "right"): TextStyle => ({
    ...textStyles(theme).label,
    width,
    textAlign: align,
    paddingVertical: 8,
  });
  return (
    <View
      style={{
        flexDirection: "row",
        alignItems: "center",
        borderBottomWidth: 1,
        borderBottomColor: theme.colors.border,
        paddingHorizontal: 8,
      }}
    >
      <Text style={cell(COLUMN.index, "left")}>#</Text>
      <Text style={{ ...cell(undefined, "left"), flex: 1 }}>{name}</Text>
      <Text style={cell(COLUMN.cost, "right")}>Cost</Text>
      {compact ? null : <Text style={cell(COLUMN.share, "right")}>Share</Text>}
      <Text style={cell(COLUMN.tokens, "right")}>Tokens</Text>
    </View>
  );
}

function ShareLine({
  value,
  peak,
  color,
}: {
  readonly value: number;
  readonly peak: number;
  readonly color: string;
}) {
  if (value <= 0 || peak <= 0) return null;
  return (
    <View aria-hidden style={{ marginTop: 6, height: 2, maxWidth: 192, width: "100%" }}>
      <View
        style={{
          height: 2,
          borderRadius: 1,
          minWidth: 8,
          width: `${(value / peak) * 100}%`,
          backgroundColor: color,
        }}
      />
    </View>
  );
}

function TextLink({
  theme,
  label,
  accessibilityLabel,
  onPress,
}: {
  readonly theme: PluginTheme;
  readonly label: string;
  readonly accessibilityLabel: string;
  readonly onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      hitSlop={6}
      onPress={onPress}
    >
      <Text style={{ color: theme.colors.accent, fontSize: 12, lineHeight: 16, fontWeight: "500" }}>
        {label}
      </Text>
    </Pressable>
  );
}

function MachineChip({ theme, label }: { readonly theme: PluginTheme; readonly label: string }) {
  return (
    <View
      style={{
        paddingHorizontal: 6,
        paddingVertical: 1,
        borderRadius: 999,
        borderWidth: 1,
        borderColor: theme.colors.border,
        backgroundColor: theme.colors.surface1,
      }}
    >
      <Text numberOfLines={1} style={[textStyles(theme).label, { fontSize: 11, maxWidth: 160 }]}>
        {label}
      </Text>
    </View>
  );
}

interface RowFrame {
  readonly index: number;
  readonly title: string;
  readonly leading?: ReactNode;
  readonly trailing?: ReactNode;
  readonly detail: string;
  readonly amount: BreakdownAmount;
  readonly barColor: string;
  readonly peak: number;
  readonly selected: boolean;
  readonly onPress: () => void;
}

function BreakdownRow({
  theme,
  compact,
  metric,
  row,
}: Pick<BreakdownCardsProps, "theme" | "compact" | "metric"> & { readonly row: RowFrame }) {
  const text = textStyles(theme);
  return (
    <HoverRow
      theme={theme}
      accessibilityLabel={`Filter by ${row.title}`}
      selected={row.selected}
      onPress={row.onPress}
      style={{
        flexDirection: "row",
        alignItems: "center",
        paddingHorizontal: 8,
        paddingVertical: 10,
        borderBottomWidth: 1,
        borderBottomColor: theme.colors.border,
      }}
    >
      <Text style={[text.label, { width: COLUMN.index, fontVariant: TABULAR }]}>{row.index}</Text>
      <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
        <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 8 }}>
          {row.leading}
          <Text numberOfLines={1} style={[text.body, { flexShrink: 1 }]}>
            {row.title}
          </Text>
          {row.trailing}
        </View>
        {row.detail ? (
          <Text numberOfLines={1} style={text.label}>
            {row.detail}
          </Text>
        ) : null}
        <ShareLine value={metricValue(row.amount, metric)} peak={row.peak} color={row.barColor} />
      </View>
      <Figures theme={theme} compact={compact} metric={metric} amount={row.amount} />
    </HoverRow>
  );
}

function MachineRows({
  theme,
  compact,
  metric,
  machines,
  machineLabel,
}: Pick<BreakdownCardsProps, "theme" | "compact" | "metric" | "machineLabel"> & {
  readonly machines: readonly MachineAmount[];
}) {
  const text = textStyles(theme);
  return (
    <>
      {machines.map((machine) => (
        <View
          key={machine.serverId}
          style={{
            flexDirection: "row",
            alignItems: "center",
            paddingLeft: 8 + COLUMN.index,
            paddingRight: 8,
            paddingVertical: 6,
            borderBottomWidth: 1,
            borderBottomColor: theme.colors.border,
            backgroundColor: theme.colors.surface1,
          }}
        >
          <View style={{ flex: 1, minWidth: 0 }}>
            <Text numberOfLines={1} style={text.body}>
              {machineLabel(machine.serverId)}
            </Text>
            {machine.root ? (
              <Text numberOfLines={1} style={text.label}>
                {machine.root}
              </Text>
            ) : null}
          </View>
          <Figures theme={theme} compact={compact} metric={metric} amount={machine} />
        </View>
      ))}
    </>
  );
}

function peakOf(rows: readonly BreakdownAmount[], metric: UsageMetric): number {
  return rows.reduce((max, row) => Math.max(max, metricValue(row, metric)), 0);
}

function ProjectsCard(props: BreakdownCardsProps) {
  const { theme, compact, metric, projects, showMachines, machineLabel, isKept, onToggle } = props;
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());
  if (projects.length === 0) return null;
  const rows = rankRows(projects, metric);
  const peak = peakOf(rows, metric);
  const toggleExpanded = (key: string) =>
    setExpanded((open) => {
      const next = new Set(open);
      if (!next.delete(key)) next.add(key);
      return next;
    });
  return (
    <Section theme={theme} title="Projects" gap={12}>
      <View>
        <TableHeader theme={theme} compact={compact} name="Project" />
        {rows.map((project, index) => {
          const open = expanded.has(project.key);
          const split = showMachines && project.machines.length > 1;
          const trailing = showMachines ? (
            <>
              {project.machines.map((machine) => (
                <MachineChip
                  key={machine.serverId}
                  theme={theme}
                  label={machineLabel(machine.serverId)}
                />
              ))}
              {split ? (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={`${open ? "Hide" : "Show"} machines for ${project.name}`}
                  aria-expanded={open}
                  hitSlop={6}
                  onPress={() => toggleExpanded(project.key)}
                >
                  <Icon
                    name={open ? "ChevronUp" : "ChevronDown"}
                    size={14}
                    color={theme.colors.foregroundMuted}
                  />
                </Pressable>
              ) : null}
            </>
          ) : null;
          return (
            <View key={project.key}>
              <BreakdownRow
                theme={theme}
                compact={compact}
                metric={metric}
                row={{
                  index: index + 1,
                  title: project.name,
                  trailing,
                  detail: detailLine([
                    project.agents > 0 ? countLabel(project.agents, "agent", "agents") : null,
                    project.sessions === null
                      ? null
                      : countLabel(project.sessions, "session", "sessions"),
                  ]),
                  amount: project,
                  barColor: theme.colors.foregroundMuted,
                  peak,
                  selected: isKept("projects", project.key),
                  onPress: () => onToggle("projects", project.key),
                }}
              />
              {split && open ? (
                <MachineRows
                  theme={theme}
                  compact={compact}
                  metric={metric}
                  machines={project.machines}
                  machineLabel={machineLabel}
                />
              ) : null}
            </View>
          );
        })}
      </View>
    </Section>
  );
}

function AgentsCard(props: BreakdownCardsProps) {
  const { theme, compact, metric, agents, isKept, onToggle, onOpenAgent, localServerId } = props;
  if (agents.length === 0) return null;
  const colors = providerColors(theme);
  const rows = rankRows(agents, metric);
  const peak = peakOf(rows, metric);
  return (
    <Section theme={theme} title="Agents" gap={12}>
      <View>
        <TableHeader theme={theme} compact={compact} name="Agent" />
        {rows.map((agent, index) => {
          const target = agent.target;
          const open =
            onOpenAgent && target?.serverId === localServerId ? () => onOpenAgent(target) : null;
          return (
            <BreakdownRow
              key={agent.key}
              theme={theme}
              compact={compact}
              metric={metric}
              row={{
                index: index + 1,
                title: agent.title,
                leading: <ProviderMark provider={agent.provider} size={14} theme={theme} />,
                trailing: open ? (
                  <TextLink
                    theme={theme}
                    label="Open"
                    accessibilityLabel={`Open ${agent.title}`}
                    onPress={open}
                  />
                ) : null,
                detail: detailLine([
                  agent.workspace,
                  agent.model,
                  agent.sessions === null
                    ? null
                    : countLabel(agent.sessions, "session", "sessions"),
                ]),
                amount: agent,
                barColor: colors[agent.provider],
                peak,
                selected: isKept("agents", agent.key),
                onPress: () => onToggle("agents", agent.key),
              }}
            />
          );
        })}
      </View>
    </Section>
  );
}

export function BreakdownCards(props: BreakdownCardsProps) {
  return (
    <>
      <ProjectsCard {...props} />
      <AgentsCard {...props} />
    </>
  );
}
