import type { PluginTheme } from "@getpaseo/plugin";
import { Icon } from "@getpaseo/plugin/client/ui";
import { memo, type ReactNode, useCallback, useMemo, useState } from "react";
import { type LayoutChangeEvent, Pressable, Text, type TextStyle, View } from "react-native";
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
import { type TableColumns, tableColumns, tableMode } from "./responsive.js";
import { ICON, roles, TABULAR, TEXT } from "./scale.js";
import { ChangeNote, HoverRow, textStyles, useMeasuredWidth } from "./ui.js";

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

function useTableColumns(compact: boolean): [TableColumns, (event: LayoutChangeEvent) => void] {
  const [width, onLayout] = useMeasuredWidth("breakdown-table");
  return [tableColumns(tableMode(width, compact)), onLayout];
}

const countLabel = (count: number, one: string, many: string) =>
  `${formatCount(count)} ${count === 1 ? one : many}`;

function detailLine(parts: readonly (string | null)[]): string {
  return parts.filter(Boolean).join(" · ");
}

function figureStyle(theme: PluginTheme, width: number, strong = false): TextStyle {
  return {
    ...textStyles(theme).body,
    width,
    flexShrink: 0,
    textAlign: "right",
    color: strong ? theme.colors.foreground : theme.colors.foregroundMuted,
    fontVariant: TABULAR,
  };
}

function NarrowFigures({
  theme,
  width,
  metric,
  costText,
  tokensText,
  unpriced,
}: {
  readonly theme: PluginTheme;
  readonly width: number;
  readonly metric: UsageMetric;
  readonly costText: string;
  readonly tokensText: string;
  readonly unpriced: boolean;
}) {
  const text = textStyles(theme);
  const tokensPrimary = metric === "tokens";
  const primary = tokensPrimary ? tokensText : costText;
  const secondary = tokensPrimary ? costText : tokensText;
  const primaryColor =
    tokensPrimary || !unpriced ? theme.colors.foreground : theme.colors.foregroundMuted;
  return (
    <View style={{ width, flexShrink: 0, alignItems: "flex-end", gap: 1 }}>
      <Text numberOfLines={1} style={[text.body, { color: primaryColor, fontVariant: TABULAR }]}>
        {primary}
      </Text>
      <Text numberOfLines={1} style={[text.label, { fontVariant: TABULAR }]}>
        {secondary}
      </Text>
    </View>
  );
}

function shareOf(
  amount: BreakdownAmount | MachineAmount,
  metric: UsageMetric,
  unpriced: boolean,
): number | null {
  if (!("costShare" in amount)) return null;
  if (metric === "tokens") return amount.tokenShare;
  return unpriced ? null : amount.costShare;
}

function Figures({
  theme,
  columns,
  metric,
  amount,
  unpriced = false,
}: {
  readonly theme: PluginTheme;
  readonly columns: TableColumns;
  readonly metric: UsageMetric;
  readonly amount: BreakdownAmount | MachineAmount;
  readonly unpriced?: boolean;
}) {
  const costText = unpriced ? "Unpriced" : formatUsd(amount.costUsd);
  const tokensText = formatTokens(amount.totalTokens);
  if (columns.mode === "narrow") {
    return (
      <NarrowFigures
        theme={theme}
        width={columns.figure}
        metric={metric}
        costText={costText}
        tokensText={tokensText}
        unpriced={unpriced}
      />
    );
  }
  const share = shareOf(amount, metric, unpriced);
  return (
    <>
      <Text numberOfLines={1} style={figureStyle(theme, columns.cost, !unpriced)}>
        {costText}
      </Text>
      {columns.mode === "wide" ? (
        <Text numberOfLines={1} style={figureStyle(theme, columns.share)}>
          {share === null ? "" : formatPercent(share)}
        </Text>
      ) : null}
      <Text numberOfLines={1} style={figureStyle(theme, columns.tokens)}>
        {tokensText}
      </Text>
    </>
  );
}

const TableHeader = memo(function TableHeader({
  theme,
  columns,
  metric,
  name,
  interactive = false,
}: {
  readonly theme: PluginTheme;
  readonly columns: TableColumns;
  readonly metric: UsageMetric;
  readonly name: string;
  readonly interactive?: boolean;
}) {
  const cell = (width: number | undefined, align: "left" | "right"): TextStyle => ({
    ...textStyles(theme).label,
    width,
    flexShrink: width === undefined ? 1 : 0,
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
      <Text style={cell(columns.index, "left")}>#</Text>
      <Text style={{ ...cell(undefined, "left"), flex: 1, minWidth: 0 }}>{name}</Text>
      {columns.mode === "narrow" ? (
        <Text style={cell(columns.figure, "right")}>{metric === "tokens" ? "Tokens" : "Cost"}</Text>
      ) : (
        <>
          <Text style={cell(columns.cost, "right")}>Cost</Text>
          {columns.mode === "wide" ? <Text style={cell(columns.share, "right")}>Share</Text> : null}
          <Text style={cell(columns.tokens, "right")}>Tokens</Text>
        </>
      )}
      {interactive ? <View aria-hidden style={{ width: columns.cue, flexShrink: 0 }} /> : null}
    </View>
  );
});

function ShareLine({
  value,
  peak,
  color,
}: {
  readonly value: number;
  readonly peak: number;
  readonly color: string;
}) {
  return (
    <View aria-hidden style={{ marginTop: 6, height: 2, maxWidth: 192, width: "100%" }}>
      {value > 0 && peak > 0 ? (
        <View
          style={{
            height: 2,
            borderRadius: 1,
            minWidth: 8,
            width: `${(value / peak) * 100}%`,
            backgroundColor: color,
          }}
        />
      ) : null}
    </View>
  );
}

function MachineChip({ theme, label }: { readonly theme: PluginTheme; readonly label: string }) {
  return (
    <View
      style={{
        maxWidth: "100%",
        flexShrink: 1,
        paddingHorizontal: 6,
        paddingVertical: 1,
        borderRadius: 999,
        borderWidth: 1,
        borderColor: theme.colors.border,
        backgroundColor: theme.colors.surface1,
      }}
    >
      <Text
        numberOfLines={1}
        style={[textStyles(theme).label, { ...TEXT["2xs"], flexShrink: 1, maxWidth: 160 }]}
      >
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

function RowCue({
  theme,
  width,
  hovered,
}: {
  readonly theme: PluginTheme;
  readonly width: number;
  readonly hovered: boolean;
}) {
  const role = roles(theme);
  return (
    <View
      aria-hidden
      style={{
        width,
        flexShrink: 0,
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
  return (
    <View
      style={{
        minHeight: TEXT.xs.lineHeight,
        flexDirection: "row",
        flexWrap: "wrap",
        alignItems: "center",
        columnGap: 8,
        rowGap: 2,
      }}
    >
      {detail ? (
        <Text numberOfLines={1} style={[textStyles(theme).label, { flexShrink: 1 }]}>
          {detail}
        </Text>
      ) : null}
      <ChangeNote theme={theme} change={change} />
    </View>
  );
}

function RowTitleBlock({
  theme,
  inlineTrailing,
  leading,
  title,
  trailing,
}: {
  readonly theme: PluginTheme;
  readonly inlineTrailing: boolean;
  readonly leading?: ReactNode;
  readonly title: string;
  readonly trailing?: ReactNode;
}) {
  const text = textStyles(theme);
  const titleNode = (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexShrink: 1, minWidth: 0 }}>
      {leading}
      <Text numberOfLines={1} style={[text.body, { flexShrink: 1, minWidth: 0 }]}>
        {title}
      </Text>
    </View>
  );
  if (inlineTrailing || !trailing) {
    return (
      <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 6, minWidth: 0 }}>
        {titleNode}
        {trailing}
      </View>
    );
  }
  return (
    <View style={{ gap: 4, minWidth: 0 }}>
      {titleNode}
      <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 6, minWidth: 0, maxWidth: "100%" }}>
        {trailing}
      </View>
    </View>
  );
}

const BreakdownRow = memo(function BreakdownRow({
  theme,
  columns,
  metric,
  row,
}: Pick<ProjectTableProps, "theme" | "metric"> & {
  readonly columns: TableColumns;
  readonly row: RowFrame;
}) {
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
          <Text style={[text.label, { width: columns.index, flexShrink: 0, fontVariant: TABULAR }]}>
            {row.index}
          </Text>
          <View style={{ flex: 1, minWidth: 0, overflow: "hidden", paddingRight: 8, gap: 2 }}>
            <RowTitleBlock
              theme={theme}
              inlineTrailing={columns.mode === "wide"}
              leading={row.leading}
              title={row.title}
              trailing={row.trailing}
            />
            <DetailLine theme={theme} detail={row.detail} change={row.change} />
            <ShareLine value={metricValue(row.amount, metric)} peak={row.peak} color={row.barColor} />
          </View>
          <Figures
            theme={theme}
            columns={columns}
            metric={metric}
            amount={row.amount}
            unpriced={row.unpriced}
          />
          {row.onPress ? <RowCue theme={theme} width={columns.cue} hovered={hovered} /> : null}
        </>
      )}
    </HoverRow>
  );
});

const MachineRows = memo(function MachineRows({
  theme,
  columns,
  metric,
  machines,
  machineLabel,
  interactive,
}: Pick<ProjectTableProps, "theme" | "metric"> & {
  readonly columns: TableColumns;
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
            paddingLeft: 8 + columns.index,
            paddingRight: 8,
            paddingVertical: 6,
            borderBottomWidth: 1,
            borderBottomColor: theme.colors.border,
            backgroundColor: theme.colors.surface1,
          }}
        >
          <View style={{ flex: 1, minWidth: 0, overflow: "hidden", paddingRight: 8 }}>
            <Text numberOfLines={1} style={text.body}>
              {machineLabel(machine.serverId)}
            </Text>
            {machine.root ? (
              <Text numberOfLines={1} style={text.label}>
                {machine.root}
              </Text>
            ) : null}
          </View>
          <Figures theme={theme} columns={columns} metric={metric} amount={machine} />
          {interactive ? <View aria-hidden style={{ width: columns.cue, flexShrink: 0 }} /> : null}
        </View>
      ))}
    </>
  );
});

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

function useToggleSet(): [ReadonlySet<string>, (key: string) => void] {
  const [members, setMembers] = useState<ReadonlySet<string>>(() => new Set());
  const toggle = useCallback(
    (key: string) =>
      setMembers((current) => {
        const next = new Set(current);
        if (!next.delete(key)) next.add(key);
        return next;
      }),
    [],
  );
  return [members, toggle];
}

function NoRows({ theme }: Pick<ProjectTableProps, "theme">) {
  return (
    <Text style={[textStyles(theme).muted, { textAlign: "center", paddingVertical: 24 }]}>
      No activity in this window.
    </Text>
  );
}

const ModelTableRow = memo(function ModelTableRow({
  itemKey,
  theme,
  columns,
  metric,
  model,
  index,
  barColor,
  peak,
  comparison,
  highlighted,
  onHoverKeyChange,
  onOpenModel,
}: {
  readonly itemKey: string;
  readonly theme: PluginTheme;
  readonly columns: TableColumns;
  readonly metric: UsageMetric;
  readonly model: ModelTotals;
  readonly index: number;
  readonly barColor: string;
  readonly peak: number;
  readonly comparison?: Comparison;
  readonly highlighted: boolean;
  readonly onHoverKeyChange?: (key: string, hovered: boolean) => void;
  readonly onOpenModel?: (key: string) => void;
}) {
  const handleHoverChange = useCallback(
    (hovered: boolean) => onHoverKeyChange?.(itemKey, hovered),
    [onHoverKeyChange, itemKey],
  );
  const handlePress = useCallback(() => onOpenModel?.(itemKey), [onOpenModel, itemKey]);
  const leading = useMemo(
    () => <ProviderMark provider={model.provider} size={14} theme={theme} />,
    [model.provider, theme],
  );
  const row = useMemo<RowFrame>(
    () => ({
      index,
      title: model.model,
      leading,
      detail: "",
      change: modelChange(comparison, model, metric),
      amount: model,
      unpriced: model.unpriced,
      barColor,
      peak,
      highlighted,
      onHoverChange: onHoverKeyChange ? handleHoverChange : undefined,
      onPress: onOpenModel ? handlePress : undefined,
    }),
    [
      index,
      model,
      leading,
      comparison,
      metric,
      barColor,
      peak,
      highlighted,
      onHoverKeyChange,
      handleHoverChange,
      onOpenModel,
      handlePress,
    ],
  );
  return <BreakdownRow theme={theme} columns={columns} metric={metric} row={row} />;
});

export const ModelBreakdownTable = memo(function ModelBreakdownTable({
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
  const [columns, onLayout] = useTableColumns(compact);
  const colors = useMemo(() => providerColors(theme), [theme]);
  const sorted = useMemo(() => sortModels(models, metric), [models, metric]);
  const peak = useMemo(() => peakOf(sorted, metric), [sorted, metric]);
  const page = paging?.page ?? 1;
  const pageSize = paging?.pageSize ?? "all";
  const slice = useMemo(() => paginate(sorted, page, pageSize), [sorted, page, pageSize]);
  const interactive = Boolean(onOpenModel);
  return (
    <View onLayout={onLayout} style={{ flexGrow: 1 }}>
      <TableHeader
        theme={theme}
        columns={columns}
        metric={metric}
        name="Model"
        interactive={interactive}
      />
      {sorted.length === 0 ? <NoRows theme={theme} /> : null}
      {slice.rows.map((model, index) => {
        const key = modelKey(model);
        return (
          <ModelTableRow
            key={key}
            itemKey={key}
            theme={theme}
            columns={columns}
            metric={metric}
            model={model}
            index={slice.start + index}
            barColor={colors[model.provider]}
            peak={peak}
            comparison={comparison}
            highlighted={highlightedKeys?.has(key) ?? false}
            onHoverKeyChange={onHoverKeyChange}
            onOpenModel={onOpenModel}
          />
        );
      })}
      {paging ? (
        <Pager
          theme={theme}
          page={paging.page}
          slice={slice}
          pageSize={paging.pageSize}
          showPageSize={!paging.hidePageSize}
          onPageChange={paging.onPageChange}
          onPageSizeChange={paging.onPageSizeChange}
        />
      ) : null}
    </View>
  );
});

const ProjectItem = memo(function ProjectItem({
  theme,
  columns,
  metric,
  project,
  index,
  peak,
  showMachines,
  open,
  highlighted,
  comparison,
  machineLabel,
  onToggleProject,
  onHoverKeyChange,
  onOpenProject,
}: Pick<ProjectTableProps, "theme" | "metric" | "comparison" | "onOpenProject"> & {
  readonly columns: TableColumns;
  readonly project: ProjectRow;
  readonly index: number;
  readonly peak: number;
  readonly showMachines: boolean;
  readonly open: boolean;
  readonly highlighted: boolean;
  readonly machineLabel: (serverId: string) => string;
  readonly onToggleProject: (key: string) => void;
  readonly onHoverKeyChange?: (key: string, hovered: boolean) => void;
}) {
  const split = showMachines && project.machines.length > 1;
  const handleToggle = useCallback(
    () => onToggleProject(project.key),
    [onToggleProject, project.key],
  );
  const handleHoverChange = useCallback(
    (hovered: boolean) => onHoverKeyChange?.(project.key, hovered),
    [onHoverKeyChange, project.key],
  );
  const handlePress = useCallback(
    () => onOpenProject?.(project.key),
    [onOpenProject, project.key],
  );
  const row = useMemo<RowFrame>(
    () => ({
      index,
      title: project.name,
      trailing: showMachines ? (
        <Machines
          theme={theme}
          project={project}
          machineLabel={machineLabel}
          open={split ? open : null}
          onExpand={handleToggle}
        />
      ) : null,
      detail: projectDetail(project),
      change: rowChange(comparison, "projects", project.key, project, metric),
      amount: project,
      barColor: theme.colors.accent,
      peak,
      highlighted,
      onHoverChange: onHoverKeyChange ? handleHoverChange : undefined,
      onPress: onOpenProject ? handlePress : undefined,
    }),
    [
      index,
      project,
      showMachines,
      theme,
      machineLabel,
      split,
      open,
      handleToggle,
      comparison,
      metric,
      peak,
      highlighted,
      onHoverKeyChange,
      handleHoverChange,
      onOpenProject,
      handlePress,
    ],
  );
  return (
    <View>
      <BreakdownRow theme={theme} columns={columns} metric={metric} row={row} />
      {split && open ? (
        <MachineRows
          theme={theme}
          columns={columns}
          metric={metric}
          machines={project.machines}
          machineLabel={machineLabel}
          interactive={Boolean(onOpenProject)}
        />
      ) : null}
    </View>
  );
});

export const ProjectTable = memo(function ProjectTable(props: ProjectTableProps) {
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
  const [columns, onLayout] = useTableColumns(compact);
  const showMachines = machines.length > 1;
  const machineLabelMap = useMemo(
    () => new Map(machines.map((machine) => [machine.serverId, machine.label])),
    [machines],
  );
  const machineLabel = useCallback(
    (serverId: string) => machineLabelMap.get(serverId) ?? serverId,
    [machineLabelMap],
  );
  const [localExpanded, toggleLocal] = useToggleSet();
  const expanded = expandedProjects ?? localExpanded;
  const toggleExpanded = onToggleProject ?? toggleLocal;
  const rows = useMemo(() => rankRows(projects, metric), [projects, metric]);
  const peak = useMemo(() => peakOf(rows, metric), [rows, metric]);
  const page = paging?.page ?? 1;
  const pageSize = paging?.pageSize ?? DEFAULT_PAGE_SIZE;
  const slice = useMemo(() => paginate(rows, page, pageSize), [rows, page, pageSize]);
  return (
    <View onLayout={onLayout} style={{ flexGrow: 1 }}>
      <TableHeader
        theme={theme}
        columns={columns}
        metric={metric}
        name="Project"
        interactive={Boolean(onOpenProject)}
      />
      {rows.length === 0 ? <NoRows theme={theme} /> : null}
      {slice.rows.map((project, index) => (
        <ProjectItem
          key={project.key}
          theme={theme}
          columns={columns}
          metric={metric}
          project={project}
          index={slice.start + index}
          peak={peak}
          showMachines={showMachines}
          open={expanded.has(project.key)}
          highlighted={highlightedKeys?.has(project.key) ?? false}
          comparison={props.comparison}
          machineLabel={machineLabel}
          onToggleProject={toggleExpanded}
          onHoverKeyChange={onHoverKeyChange}
          onOpenProject={onOpenProject}
        />
      ))}
      {paging ? (
        <Pager
          theme={theme}
          page={paging.page}
          slice={slice}
          pageSize={paging.pageSize}
          showPageSize={!paging.hidePageSize}
          onPageChange={paging.onPageChange}
          onPageSizeChange={paging.onPageSizeChange}
        />
      ) : null}
    </View>
  );
});
