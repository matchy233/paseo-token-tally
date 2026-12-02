import type { PluginTheme } from "@getpaseo/plugin";
import { Icon } from "@getpaseo/plugin/client/ui";
import { type ReactNode, useState } from "react";
import { Pressable, Text, type TextStyle, View } from "react-native";
import { metricValue, modelKey, type ModelTotals, sortModels, type UsageMetric } from "./aggregate.js";
import {
  type BreakdownAmount,
  type MachineAmount,
  type ProjectRow,
  rankRows,
} from "./breakdown.js";
import { type ComparedChange, type Comparison, modelChange, rowChange } from "./comparison.js";
import { formatCount, formatPercent, formatTokens, formatUsd } from "./format.js";
import { Pager } from "./Pager.js";
import { type BreakdownPaging, DEFAULT_PAGE_SIZE, paginate } from "./pagination.js";
import { ProviderMark, providerColors } from "./providers.js";
import { ICON, roles, space, TABULAR, TEXT } from "./scale.js";
import { ChangeNote, HoverRow, textStyles } from "./ui.js";

export interface ProjectTableProps {
  readonly theme: PluginTheme;
  readonly compact: boolean;
  readonly metric: UsageMetric;
  readonly projects: readonly ProjectRow[];
  /** The machines the screen reads; rows name machines only when there is more than one. */
  readonly machines: readonly { readonly serverId: string; readonly label: string }[];
  /** The window before under the same filter; absent until every machine has answered for it. */
  readonly comparison?: Comparison;
  readonly paging?: BreakdownPaging;
  readonly highlightedKeys?: ReadonlySet<string>;
  readonly onHoverKeyChange?: (key: string, hovered: boolean) => void;
  readonly expandedProjects?: ReadonlySet<string>;
  readonly onToggleProject?: (key: string) => void;
  readonly onOpenProject?: (key: string) => void;
}

export interface ModelBreakdownTableProps {
  readonly theme: PluginTheme;
  readonly compact: boolean;
  readonly metric: UsageMetric;
  readonly models: readonly ModelTotals[];
  readonly comparison?: Comparison;
  readonly paging?: BreakdownPaging;
  readonly highlightedKeys?: ReadonlySet<string>;
  readonly onHoverKeyChange?: (key: string, hovered: boolean) => void;
  readonly onOpenModel?: (key: string) => void;
}

const COLUMN = { index: 32, cost: 104, share: 80, tokens: 80, cue: space(6) } as const;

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
  unpriced = false,
}: {
  readonly theme: PluginTheme;
  readonly compact: boolean;
  readonly metric: UsageMetric;
  readonly amount: BreakdownAmount | MachineAmount;
  readonly unpriced?: boolean;
}) {
  const share =
    "costShare" in amount
      ? metric === "tokens"
        ? amount.tokenShare
        : unpriced
          ? null
          : amount.costShare
      : null;
  return (
    <>
      <Text style={figureStyle(theme, COLUMN.cost, !unpriced)}>
        {unpriced ? "Unpriced" : formatUsd(amount.costUsd)}
      </Text>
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
  interactive = false,
}: {
  readonly theme: PluginTheme;
  readonly compact: boolean;
  readonly name: string;
  readonly interactive?: boolean;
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
      {interactive ? <View aria-hidden style={{ width: COLUMN.cue }} /> : null}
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
      <Text numberOfLines={1} style={[textStyles(theme).label, { ...TEXT["2xs"], maxWidth: 160 }]}>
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
  readonly change: ComparedChange | null;
  readonly amount: BreakdownAmount;
  readonly unpriced?: boolean;
  readonly barColor: string;
  readonly peak: number;
  readonly highlighted?: boolean;
  readonly onHoverChange?: (hovered: boolean) => void;
  readonly onPress?: () => void;
}

function RowCue({ theme, hovered }: { readonly theme: PluginTheme; readonly hovered: boolean }) {
  const role = roles(theme);
  return (
    <View
      aria-hidden
      style={{
        width: COLUMN.cue,
        alignItems: "flex-end",
        justifyContent: "center",
        opacity: hovered ? 1 : 0.28,
      }}
    >
      <Icon
        name="ChevronRight"
        size={ICON["3.5"]}
        color={hovered ? role.foreground : role.muted}
      />
    </View>
  );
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
}: Pick<ProjectTableProps, "theme" | "compact" | "metric"> & { readonly row: RowFrame }) {
  const text = textStyles(theme);
  return (
    <HoverRow
      theme={theme}
      accessibilityLabel={row.title}
      highlighted={row.highlighted}
      onHoverChange={row.onHoverChange}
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
      {(hovered) => (
        <>
          <Text style={[text.label, { width: COLUMN.index, fontVariant: TABULAR }]}>
            {row.index}
          </Text>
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
          <Figures
            theme={theme}
            compact={compact}
            metric={metric}
            amount={row.amount}
            unpriced={row.unpriced}
          />
          {row.onPress ? <RowCue theme={theme} hovered={hovered} /> : null}
        </>
      )}
    </HoverRow>
  );
}

function MachineRows({
  theme,
  compact,
  metric,
  machines,
  machineLabel,
  interactive,
}: Pick<ProjectTableProps, "theme" | "compact" | "metric"> & {
  readonly machineLabel: (serverId: string) => string;
  readonly machines: readonly MachineAmount[];
  readonly interactive: boolean;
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
          {interactive ? <View aria-hidden style={{ width: COLUMN.cue }} /> : null}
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

/** A chip per machine; `open` is null when the project has no per-machine split to show. */
function Machines({
  theme,
  project,
  machineLabel,
  open,
  onExpand,
}: Pick<ProjectTableProps, "theme"> & {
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
          onPress={(event) => {
            event.stopPropagation();
            onExpand();
          }}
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

function labelOf(machines: ProjectTableProps["machines"], serverId: string): string {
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

function NoRows({ theme }: Pick<ProjectTableProps, "theme">) {
  return (
    <Text style={[textStyles(theme).muted, { textAlign: "center", paddingVertical: 24 }]}>
      No activity in this window.
    </Text>
  );
}

export function ModelBreakdownTable({
  theme,
  compact,
  metric,
  models,
  comparison,
  paging,
  highlightedKeys,
  onHoverKeyChange,
  onOpenModel,
}: ModelBreakdownTableProps) {
  const colors = providerColors(theme);
  const sorted = sortModels(models, metric);
  const peak = peakOf(sorted, metric);
  const slice = paging
    ? paginate(sorted, paging.page, paging.pageSize)
    : paginate(sorted, 1, "all");
  const interactive = Boolean(onOpenModel);
  return (
    <View>
      <TableHeader theme={theme} compact={compact} name="Model" interactive={interactive} />
      {sorted.length === 0 ? <NoRows theme={theme} /> : null}
      {slice.rows.map((model, index) => {
        const key = modelKey(model);
        return (
          <BreakdownRow
            key={key}
            theme={theme}
            compact={compact}
            metric={metric}
            row={{
              index: slice.start + index,
              title: model.model,
              leading: <ProviderMark provider={model.provider} size={14} theme={theme} />,
              detail: "",
              change: modelChange(comparison, model, metric),
              amount: model,
              unpriced: model.unpriced,
              barColor: colors[model.provider],
              peak,
              highlighted: highlightedKeys?.has(key) ?? false,
              onHoverChange: onHoverKeyChange && ((hovered) => onHoverKeyChange(key, hovered)),
              onPress: onOpenModel && (() => onOpenModel(key)),
            }}
          />
        );
      })}
      {paging ? (
        <Pager
          theme={theme}
          page={paging.page}
          slice={slice}
          pageSize={paging.pageSize}
          onPageChange={paging.onPageChange}
          onPageSizeChange={paging.onPageSizeChange}
        />
      ) : null}
    </View>
  );
}

function ProjectItem({
  theme,
  compact,
  metric,
  project,
  index,
  peak,
  showMachines,
  open,
  highlighted,
  comparison,
  machineLabel,
  onToggle,
  onHoverChange,
  onOpenProject,
}: Pick<ProjectTableProps, "theme" | "compact" | "metric" | "comparison" | "onOpenProject"> & {
  readonly project: ProjectRow;
  readonly index: number;
  readonly peak: number;
  readonly showMachines: boolean;
  readonly open: boolean;
  readonly highlighted: boolean;
  readonly machineLabel: (serverId: string) => string;
  readonly onToggle: () => void;
  readonly onHoverChange?: (hovered: boolean) => void;
}) {
  const split = showMachines && project.machines.length > 1;
  return (
    <View>
      <BreakdownRow
        theme={theme}
        compact={compact}
        metric={metric}
        row={{
          index,
          title: project.name,
          trailing: showMachines ? (
            <Machines
              theme={theme}
              project={project}
              machineLabel={machineLabel}
              open={split ? open : null}
              onExpand={onToggle}
            />
          ) : null,
          detail: projectDetail(project),
          change: rowChange(comparison, "projects", project.key, project, metric),
          amount: project,
          barColor: theme.colors.accent,
          peak,
          highlighted,
          onHoverChange,
          onPress: onOpenProject && (() => onOpenProject(project.key)),
        }}
      />
      {split && open ? (
        <MachineRows
          theme={theme}
          compact={compact}
          metric={metric}
          machines={project.machines}
          machineLabel={machineLabel}
          interactive={Boolean(onOpenProject)}
        />
      ) : null}
    </View>
  );
}

export function ProjectTable(props: ProjectTableProps) {
  const {
    theme,
    compact,
    metric,
    projects,
    machines,
    paging,
    highlightedKeys,
    onHoverKeyChange,
    expandedProjects,
    onToggleProject,
    onOpenProject,
  } = props;
  const showMachines = machines.length > 1;
  const machineLabel = (serverId: string) => labelOf(machines, serverId);
  const [localExpanded, toggleLocal] = useToggleSet();
  const expanded = expandedProjects ?? localExpanded;
  const toggleExpanded = onToggleProject ?? toggleLocal;
  const rows = rankRows(projects, metric);
  const peak = peakOf(rows, metric);
  const slice = paging
    ? paginate(rows, paging.page, paging.pageSize)
    : paginate(rows, 1, DEFAULT_PAGE_SIZE);
  return (
    <View>
      <TableHeader
        theme={theme}
        compact={compact}
        name="Project"
        interactive={Boolean(onOpenProject)}
      />
      {rows.length === 0 ? <NoRows theme={theme} /> : null}
      {slice.rows.map((project, index) => (
        <ProjectItem
          key={project.key}
          theme={theme}
          compact={compact}
          metric={metric}
          project={project}
          index={slice.start + index}
          peak={peak}
          showMachines={showMachines}
          open={expanded.has(project.key)}
          highlighted={highlightedKeys?.has(project.key) ?? false}
          comparison={props.comparison}
          machineLabel={machineLabel}
          onToggle={() => toggleExpanded(project.key)}
          onHoverChange={
            onHoverKeyChange && ((hovered) => onHoverKeyChange(project.key, hovered))
          }
          onOpenProject={onOpenProject}
        />
      ))}
      {paging ? (
        <Pager
          theme={theme}
          page={paging.page}
          slice={slice}
          pageSize={paging.pageSize}
          onPageChange={paging.onPageChange}
          onPageSizeChange={paging.onPageSizeChange}
        />
      ) : null}
    </View>
  );
}
