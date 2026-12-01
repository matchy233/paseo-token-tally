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
import { type CollaborationNode, type CollaborationTree, rankTrees } from "./collaboration.js";
import { type ComparedChange, type Comparison, rowChange } from "./comparison.js";
import { formatCount, formatPercent, formatTokens, formatUsd } from "./format.js";
import { ProviderMark, providerColors } from "./providers.js";
import { TABULAR } from "./scale.js";
import { ChangeNote, HoverRow, Section, TextLink, textStyles } from "./ui.js";

type AgentTarget = NonNullable<AgentRow["target"]>;
type CardDimension = "projects" | "agents";

export interface BreakdownCardsProps {
  readonly theme: PluginTheme;
  readonly compact: boolean;
  readonly metric: UsageMetric;
  readonly projects: readonly ProjectRow[];
  readonly agents: readonly AgentRow[];
  readonly trees: readonly CollaborationTree[];
  /** The machines the screen reads; rows name machines only when there is more than one. */
  readonly machines: readonly { readonly serverId: string; readonly label: string }[];
  readonly isKept: (dimension: CardDimension, value: string) => boolean;
  readonly onToggle: (dimension: CardDimension, value: string) => void;
  /** Present only when this Paseo app can open an agent. */
  readonly onOpenAgent?: (target: AgentTarget) => void;
  /** Machines that can open an agent now; an agent on any other machine gets no Open link. */
  readonly onlineMachines: ReadonlySet<string>;
  /** The window before under the same filter; absent until every machine has answered for it. */
  readonly comparison?: Comparison;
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
  /** Null on rows nested under a ranked row. */
  readonly index: number | null;
  readonly title: string;
  readonly leading?: ReactNode;
  readonly trailing?: ReactNode;
  readonly detail: string;
  readonly change: ComparedChange | null;
  readonly amount: BreakdownAmount;
  readonly barColor: string;
  readonly peak: number;
  readonly selected: boolean;
  /** Filters by the row unless `press` says otherwise; absent rows do nothing when tapped. */
  readonly onPress?: () => void;
  readonly press?: { readonly label: string; readonly expanded: boolean };
}

function DetailLine({
  theme,
  detail,
  change,
}: {
  readonly theme: PluginTheme;
  readonly detail: string;
  readonly change: ComparedChange | null;
}) {
  if (!detail && !change) return null;
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
      {detail ? (
        <Text numberOfLines={1} style={[textStyles(theme).label, { flexShrink: 1 }]}>
          {detail}
        </Text>
      ) : null}
      <ChangeNote theme={theme} change={change} />
    </View>
  );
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
      accessibilityLabel={row.press?.label ?? `Filter by ${row.title}`}
      selected={row.selected}
      expanded={row.press?.expanded}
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
        <DetailLine theme={theme} detail={row.detail} change={row.change} />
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
}: Pick<BreakdownCardsProps, "theme" | "compact" | "metric"> & {
  readonly machineLabel: (serverId: string) => string;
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

const sessionsPart = (sessions: number | null) =>
  sessions === null ? null : countLabel(sessions, "session", "sessions");

const projectDetail = (project: ProjectRow) =>
  detailLine([
    project.agents > 0 ? countLabel(project.agents, "agent", "agents") : null,
    sessionsPart(project.sessions),
  ]);

const agentDetail = (agent: AgentRow) =>
  detailLine([agent.workspace, agent.model, sessionsPart(agent.sessions)]);

/** A chip per machine; `open` is null when the project has no per-machine split to show. */
function Machines({
  theme,
  project,
  machineLabel,
  open,
  onExpand,
}: Pick<BreakdownCardsProps, "theme"> & {
  readonly machineLabel: (serverId: string) => string;
  readonly project: ProjectRow;
  readonly open: boolean | null;
  readonly onExpand: () => void;
}) {
  return (
    <>
      {project.machines.map((machine) => (
        <MachineChip key={machine.serverId} theme={theme} label={machineLabel(machine.serverId)} />
      ))}
      {open === null ? null : (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`${open ? "Hide" : "Show"} machines for ${project.name}`}
          aria-expanded={open}
          hitSlop={6}
          onPress={onExpand}
        >
          <Icon
            name={open ? "ChevronUp" : "ChevronDown"}
            size={14}
            color={theme.colors.foregroundMuted}
          />
        </Pressable>
      )}
    </>
  );
}

function peakOf(rows: readonly BreakdownAmount[], metric: UsageMetric): number {
  return rows.reduce((max, row) => Math.max(max, metricValue(row, metric)), 0);
}

function labelOf(machines: BreakdownCardsProps["machines"], serverId: string): string {
  return machines.find((machine) => machine.serverId === serverId)?.label ?? serverId;
}

function useToggleSet(): [ReadonlySet<string>, (key: string) => void] {
  const [members, setMembers] = useState<ReadonlySet<string>>(new Set());
  const toggle = (key: string) =>
    setMembers((current) => {
      const next = new Set(current);
      if (!next.delete(key)) next.add(key);
      return next;
    });
  return [members, toggle];
}

function ProjectsCard(props: BreakdownCardsProps) {
  const { theme, compact, metric, projects, machines, isKept, onToggle } = props;
  const showMachines = machines.length > 1;
  const machineLabel = (serverId: string) => labelOf(machines, serverId);
  const [expanded, toggleExpanded] = useToggleSet();
  if (projects.length === 0) return null;
  const rows = rankRows(projects, metric);
  const peak = peakOf(rows, metric);
  return (
    <Section theme={theme} title="Projects" gap={12}>
      <View>
        <TableHeader theme={theme} compact={compact} name="Project" />
        {rows.map((project, index) => {
          const open = expanded.has(project.key);
          const split = showMachines && project.machines.length > 1;
          return (
            <View key={project.key}>
              <BreakdownRow
                theme={theme}
                compact={compact}
                metric={metric}
                row={{
                  index: index + 1,
                  title: project.name,
                  trailing: showMachines ? (
                    <Machines
                      theme={theme}
                      project={project}
                      machineLabel={machineLabel}
                      open={split ? open : null}
                      onExpand={() => toggleExpanded(project.key)}
                    />
                  ) : null,
                  detail: projectDetail(project),
                  change: rowChange(props.comparison, "projects", project.key, project, metric),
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

function OpenLink({
  agent,
  theme,
  onOpenAgent,
  onlineMachines,
}: Pick<BreakdownCardsProps, "theme" | "onOpenAgent" | "onlineMachines"> & {
  readonly agent: AgentRow;
}) {
  const target = agent.target;
  if (!onOpenAgent || !target || !onlineMachines.has(target.serverId)) return null;
  return (
    <TextLink
      theme={theme}
      label="Open"
      accessibilityLabel={`Open ${agent.title}`}
      onPress={() => onOpenAgent(target)}
    />
  );
}

function AgentsCard(props: BreakdownCardsProps) {
  const { theme, compact, metric, agents, isKept, onToggle } = props;
  if (agents.length === 0) return null;
  const colors = providerColors(theme);
  const rows = rankRows(agents, metric);
  const peak = peakOf(rows, metric);
  return (
    <Section theme={theme} title="Agents" gap={12}>
      <View>
        <TableHeader theme={theme} compact={compact} name="Agent" />
        {rows.map((agent, index) => (
          <BreakdownRow
            key={agent.key}
            theme={theme}
            compact={compact}
            metric={metric}
            row={{
              index: index + 1,
              title: agent.title,
              leading: <ProviderMark provider={agent.provider} size={14} theme={theme} />,
              trailing: <OpenLink {...props} agent={agent} />,
              detail: agentDetail(agent),
              change: rowChange(props.comparison, "agents", agent.key, agent, metric),
              amount: agent,
              barColor: colors[agent.provider],
              peak,
              selected: isKept("agents", agent.key),
              onPress: () => onToggle("agents", agent.key),
            }}
          />
        ))}
      </View>
    </Section>
  );
}

const treeDetail = (tree: CollaborationTree) =>
  detailLine([
    countLabel(tree.agents, "agent", "agents"),
    `depth ${formatCount(tree.depth)}`,
    `fan-out ${formatCount(tree.fanOut)}`,
    tree.childSessions === null
      ? null
      : countLabel(tree.childSessions, "child session", "child sessions"),
  ]);

const INDENT = 16;

/** A node's row, then, once opened, its children's rows one level further in. */
function TreeRows(
  props: BreakdownCardsProps & {
    readonly node: CollaborationNode;
    readonly index: number | null;
    readonly level: number;
    readonly detail: string;
    readonly peak: number;
    readonly expanded: ReadonlySet<string>;
    readonly onExpand: (key: string) => void;
  },
) {
  const { theme, compact, metric, node, level, expanded, onExpand } = props;
  const agent = node.agent;
  const open = expanded.has(agent.key);
  const parent = node.children.length > 0;
  return (
    <>
      <BreakdownRow
        theme={theme}
        compact={compact}
        metric={metric}
        row={{
          index: props.index,
          title: agent.title,
          leading: (
            <>
              {level > 0 ? <View style={{ width: level * INDENT }} /> : null}
              <ProviderMark provider={agent.provider} size={14} theme={theme} />
            </>
          ),
          trailing: (
            <>
              <OpenLink {...props} agent={agent} />
              {parent ? (
                <Icon
                  name={open ? "ChevronUp" : "ChevronDown"}
                  size={14}
                  color={theme.colors.foregroundMuted}
                />
              ) : null}
            </>
          ),
          detail: props.detail,
          change: null,
          amount: node.amount,
          barColor: providerColors(theme)[agent.provider],
          peak: props.peak,
          selected: false,
          onPress: parent ? () => onExpand(agent.key) : undefined,
          press: {
            label: `${open ? "Hide" : "Show"} agents under ${agent.title}`,
            expanded: open,
          },
        }}
      />
      {parent && open
        ? node.children.map((child) => (
            <TreeRows
              key={child.agent.key}
              {...props}
              node={child}
              index={null}
              level={level + 1}
              detail={agentDetail(child.agent)}
            />
          ))
        : null}
    </>
  );
}

function CollaborationCard(props: BreakdownCardsProps) {
  const { theme, compact, metric, trees } = props;
  const [expanded, toggleExpanded] = useToggleSet();
  if (trees.length === 0) return null;
  const ranked = rankTrees(trees, metric);
  const peak = peakOf(
    ranked.map((tree) => tree.root.amount),
    metric,
  );
  return (
    <Section theme={theme} title="Collaboration" gap={12}>
      <View>
        <TableHeader theme={theme} compact={compact} name="Agent tree" />
        {ranked.map((tree, index) => (
          <TreeRows
            key={tree.root.agent.key}
            {...props}
            node={tree.root}
            index={index + 1}
            level={0}
            detail={treeDetail(tree)}
            peak={peak}
            expanded={expanded}
            onExpand={toggleExpanded}
          />
        ))}
      </View>
    </Section>
  );
}

export function BreakdownCards(props: BreakdownCardsProps) {
  return (
    <>
      <ProjectsCard {...props} />
      <AgentsCard {...props} />
      <CollaborationCard {...props} />
    </>
  );
}
