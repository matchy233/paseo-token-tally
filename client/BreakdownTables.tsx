import type { PluginTheme } from "@getpaseo/plugin";
import { Icon } from "@getpaseo/plugin/client/ui";
import { type ReactNode, useState } from "react";
import {
  type LayoutChangeEvent,
  Pressable,
  ScrollView,
  Text,
  type TextStyle,
  View,
} from "react-native";
import {
  metricValue,
  modelKey,
  modelProviders,
  type ModelTotals,
  sortModels,
  type UsageMetric,
} from "./aggregate.js";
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
import {
  LIST_SCROLLBAR_GUTTER,
  type TableColumns,
  tableColumns,
  tableMode,
} from "./responsive.js";
import { ICON, roles, TABULAR, TEXT } from "./scale.js";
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
  /** When set, the rows scroll inside this height instead of stretching the breakdown section. */
  readonly rowsMaxHeight?: number;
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
  /** When set, the rows scroll inside this height instead of stretching the breakdown section. */
  readonly rowsMaxHeight?: number;
}

function useTableColumns(compact: boolean): [TableColumns, (event: LayoutChangeEvent) => void] {
  const [width, setWidth] = useState(0);
  return [
    tableColumns(tableMode(width, compact)),
    (event) => setWidth(Math.floor(event.nativeEvent.layout.width)),
  ];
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

function TableHeader({
  theme,
  columns,
  metric,
  name,
  interactive = false,
  gutter = 0,
}: {
  readonly theme: PluginTheme;
  readonly columns: TableColumns;
  readonly metric: UsageMetric;
  readonly name: string;
  readonly interactive?: boolean;
  readonly gutter?: number;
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
        paddingLeft: 8,
        paddingRight: 8 + gutter,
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
  if (!detail && !change) return null;
  return (
    <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: 8, rowGap: 2 }}>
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

function BreakdownRow({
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
}

function MachineRows({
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

function RowsScroll({
  maxHeight,
  children,
}: {
  readonly maxHeight?: number;
  readonly children: ReactNode;
}) {
  if (maxHeight === undefined) return <>{children}</>;
  return (
    <ScrollView style={{ maxHeight }}>
      <View style={{ paddingRight: LIST_SCROLLBAR_GUTTER }}>{children}</View>
    </ScrollView>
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
  rowsMaxHeight,
}: ModelBreakdownTableProps) {
  const [columns, onLayout] = useTableColumns(compact);
  const colors = providerColors(theme);
  const sorted = sortModels(models, metric);
  const peak = peakOf(sorted, metric);
  const slice = paging
    ? paginate(sorted, paging.page, paging.pageSize)
    : paginate(sorted, 1, "all");
  const interactive = Boolean(onOpenModel);
  const gutter = rowsMaxHeight === undefined ? 0 : LIST_SCROLLBAR_GUTTER;
  return (
    <View onLayout={onLayout}>
      <TableHeader
        theme={theme}
        columns={columns}
        metric={metric}
        name="Model"
        interactive={interactive}
        gutter={gutter}
      />
      {sorted.length === 0 ? <NoRows theme={theme} /> : null}
      <RowsScroll maxHeight={rowsMaxHeight}>
        {slice.rows.map((model, index) => {
          const key = modelKey(model);
          return (
            <BreakdownRow
              key={key}
              theme={theme}
              columns={columns}
              metric={metric}
              row={{
                index: slice.start + index,
                title: model.model,
                leading: (
                  <View style={{ flexDirection: "row", alignItems: "center", gap: 2 }}>
                    {modelProviders(model).map((provider) => (
                      <ProviderMark key={provider} provider={provider} size={14} theme={theme} />
                    ))}
                  </View>
                ),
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
      </RowsScroll>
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
  onToggle,
  onHoverChange,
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
  readonly onToggle: () => void;
  readonly onHoverChange?: (hovered: boolean) => void;
}) {
  const split = showMachines && project.machines.length > 1;
  return (
    <View>
      <BreakdownRow
        theme={theme}
        columns={columns}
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
          columns={columns}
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
    rowsMaxHeight,
  } = props;
  const [columns, onLayout] = useTableColumns(compact);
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
  const gutter = rowsMaxHeight === undefined ? 0 : LIST_SCROLLBAR_GUTTER;
  return (
    <View onLayout={onLayout}>
      <TableHeader
        theme={theme}
        columns={columns}
        metric={metric}
        name="Project"
        interactive={Boolean(onOpenProject)}
        gutter={gutter}
      />
      {rows.length === 0 ? <NoRows theme={theme} /> : null}
      <RowsScroll maxHeight={rowsMaxHeight}>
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
            onToggle={() => toggleExpanded(project.key)}
            onHoverChange={
              onHoverKeyChange && ((hovered) => onHoverKeyChange(project.key, hovered))
            }
            onOpenProject={onOpenProject}
          />
        ))}
      </RowsScroll>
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
