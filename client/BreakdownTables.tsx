import type { PluginTheme } from "@getpaseo/plugin";
import { Icon } from "@getpaseo/plugin/client/ui";
import { memo, type ReactNode, useCallback, useMemo, useState } from "react";
import { Pressable, Text, View } from "react-native";
import type { UsageResolution } from "../shared/usage.js";
import {
  type Amount,
  breakdownPeriods,
  metricValue,
  modelKey,
  type ModelTotals,
  type PeriodTotals,
  sortModels,
  type UsageMetric,
  type UsageOverview,
} from "./aggregate.js";
import { type BreakdownAmount, type ProjectRow, rankRows } from "./breakdown.js";
import { useBreakdownWidth, useTableColumns } from "./breakdownLayout.js";
import { type ComparedChange, type Comparison, modelChange, rowChange } from "./comparison.js";
import { formatPercent, formatPeriod, formatTokens, formatUsd } from "./format.js";
import { counted } from "./modelDetails.js";
import {
  type BreakdownPaging,
  type PageSize,
  periodPageSizes,
  resolvePageSize,
} from "./pagination.js";
import { PROVIDER_LABELS, ProviderMark, providerColors } from "./providers.js";
import { periodColumns, type TableColumns } from "./responsive.js";
import { GAP, ICON, roles, space, TEXT } from "./scale.js";
import { font, row } from "./style.js";
import {
  Chip,
  type Figure,
  type FigureColumn,
  Figures,
  figureStyle,
  Table,
  TableRow,
} from "./table.js";
import { ChangeNote, HoverRow, textStyles } from "./ui.js";

interface AmountTableProps {
  readonly theme: PluginTheme;
  readonly compact: boolean;
  readonly metric: UsageMetric;
  /** The window before under the same filter; absent until every machine has answered for it. */
  readonly comparison?: Comparison;
  readonly paging?: BreakdownPaging;
  readonly highlightedKeys?: ReadonlySet<string>;
  readonly onHoverKeyChange?: (key: string, hovered: boolean) => void;
}

interface AmountRowProps extends Pick<
  AmountTableProps,
  "theme" | "metric" | "comparison" | "onHoverKeyChange"
> {
  readonly layout: TableColumns;
  readonly number: number;
  /** The largest value of all rows. */
  readonly peak: number;
  readonly highlighted: boolean;
  readonly onOpen?: (key: string) => void;
}

type AmountFigure = "Cost" | "Share" | "Tokens";

function amountColumns(
  layout: TableColumns,
  metric: UsageMetric,
): readonly FigureColumn<AmountFigure>[] {
  if (layout.mode === "narrow") return [[metric === "tokens" ? "Tokens" : "Cost", layout.figure]];
  const cost = ["Cost", layout.cost] as const;
  const tokens = ["Tokens", layout.tokens] as const;
  return layout.mode === "medium" ? [cost, tokens] : [cost, ["Share", layout.share], tokens];
}

function amountFigures(
  amount: Amount & Partial<BreakdownAmount>,
  metric: UsageMetric,
  layout: TableColumns,
  unpriced = false,
): Record<AmountFigure, Figure> {
  const cost = unpriced ? "Unpriced" : formatUsd(amount.costUsd);
  const tokens = formatTokens(amount.totalTokens);
  // An unknown cost has no share, and neither has one machine's part of a project.
  const share = metric === "tokens" ? amount.tokenShare : unpriced ? undefined : amount.costShare;
  return {
    Cost: { text: cost, strong: !unpriced, below: tokens },
    Share: { text: share === undefined ? "" : formatPercent(share) },
    Tokens: { text: tokens, strong: layout.mode === "narrow", below: cost },
  };
}

function AmountRow({
  id,
  name,
  leading,
  trailing,
  detail,
  change,
  amount,
  unpriced,
  color,
  theme,
  layout,
  metric,
  number,
  peak,
  highlighted,
  onHoverKeyChange,
  onOpen,
}: AmountRowProps & {
  readonly id: string;
  readonly name: string;
  readonly leading?: ReactNode;
  /** Stands beside the name in a wide table, else under it. */
  readonly trailing?: ReactNode;
  readonly detail?: string;
  readonly change: ComparedChange | null;
  readonly amount: BreakdownAmount;
  readonly unpriced?: boolean;
  readonly color: string;
}) {
  const { foreground, muted } = roles(theme);
  const title = (
    <View style={row(GAP.inline, { flexShrink: 1, minWidth: 0 })}>
      {leading}
      <Text
        numberOfLines={1}
        style={font(foreground, "sm", undefined, { flexShrink: 1, minWidth: 0 })}
      >
        {name}
      </Text>
    </View>
  );
  const line = row(GAP.inline, { flexWrap: "wrap", minWidth: 0 });
  return (
    <TableRow
      theme={theme}
      layout={layout}
      number={number}
      name={name}
      columns={amountColumns(layout, metric)}
      values={amountFigures(amount, metric, layout, unpriced)}
      bar={{ value: metricValue(amount, metric), peak, color }}
      highlighted={highlighted}
      onHoverChange={(hovered) => onHoverKeyChange?.(id, hovered)}
      onPress={onOpen && (() => onOpen(id))}
    >
      {!trailing ? (
        title
      ) : layout.mode === "wide" ? (
        <View style={line}>
          {title}
          {trailing}
        </View>
      ) : (
        <>
          {title}
          <View style={line}>{trailing}</View>
        </>
      )}
      <View
        style={{
          minHeight: TEXT.xs.lineHeight,
          flexDirection: "row",
          flexWrap: "wrap",
          alignItems: "center",
          columnGap: GAP.related,
          rowGap: GAP.inline,
        }}
      >
        {detail ? (
          <Text numberOfLines={1} style={font(muted, "xs", undefined, { flexShrink: 1 })}>
            {detail}
          </Text>
        ) : null}
        <ChangeNote theme={theme} change={change} />
      </View>
    </TableRow>
  );
}

/** `rows` with a cost and tokens each, and a bar that compares them with the largest one. */
function AmountTable<Row extends BreakdownAmount>({
  theme,
  compact,
  metric,
  comparison,
  paging,
  highlightedKeys,
  onHoverKeyChange,
  name,
  rows,
  pageSize,
  keyOf,
  onOpen,
  children,
}: AmountTableProps & {
  readonly name: string;
  readonly rows: readonly Row[];
  readonly pageSize?: PageSize;
  readonly keyOf: (row: Row) => string;
  readonly onOpen?: (key: string) => void;
  readonly children: (row: Row, props: AmountRowProps) => ReactNode;
}) {
  const [layout, measured] = useTableColumns(compact);
  const peak = rows.reduce((max, row) => Math.max(max, metricValue(row, metric)), 0);
  return (
    <Table
      theme={theme}
      measured={measured}
      layout={layout}
      name={name}
      columns={amountColumns(layout, metric)}
      interactive={onOpen !== undefined}
      rows={rows}
      paging={paging}
      pageSize={pageSize}
    >
      {(row, number) =>
        children(row, {
          theme,
          layout,
          metric,
          comparison,
          number,
          peak,
          highlighted: highlightedKeys?.has(keyOf(row)) ?? false,
          onHoverKeyChange,
          onOpen,
        })
      }
    </Table>
  );
}

const ModelRow = memo(function ModelRow({
  model,
  color,
  ...props
}: AmountRowProps & { readonly model: ModelTotals; readonly color: string }) {
  const { theme, metric, comparison } = props;
  return (
    <AmountRow
      {...props}
      id={modelKey(model)}
      name={model.model}
      leading={<ProviderMark provider={model.provider} size={ICON["3.5"]} theme={theme} />}
      change={modelChange(comparison, model, metric)}
      amount={model}
      unpriced={model.unpriced}
      color={color}
    />
  );
});

export interface ModelBreakdownTableProps extends AmountTableProps {
  readonly models: readonly ModelTotals[];
  readonly onOpenModel?: (key: string) => void;
}

export const ModelBreakdownTable = memo(function ModelBreakdownTable({
  models,
  onOpenModel,
  ...props
}: ModelBreakdownTableProps) {
  const { theme, metric, paging } = props;
  const colors = useMemo(() => providerColors(theme), [theme]);
  const rows = useMemo(() => sortModels(models, metric), [models, metric]);
  return (
    <AmountTable
      {...props}
      name="Model"
      rows={rows}
      pageSize={paging?.pageSize ?? "all"}
      keyOf={modelKey}
      onOpen={onOpenModel}
    >
      {(model, row) => (
        <ModelRow key={modelKey(model)} {...row} model={model} color={colors[model.provider]} />
      )}
    </AmountTable>
  );
});

const ProjectItem = memo(function ProjectItem({
  project,
  machines,
  open,
  onToggle,
  ...props
}: AmountRowProps & {
  readonly project: ProjectRow;
  readonly machines: ReadonlyMap<string, string>;
  readonly open: boolean;
  readonly onToggle: (key: string) => void;
}) {
  const { theme, layout, metric, comparison, onOpen } = props;
  const { key, name, agents, sessions } = project;
  const { accent, border, container, muted } = roles(theme);
  const several = machines.size > 1;
  const split = several && project.machines.length > 1;
  const labelOf = (serverId: string) => machines.get(serverId) ?? serverId;
  const details = [
    agents > 0 ? counted(agents, "agent") : null,
    sessions === null ? null : counted(sessions, "session"),
  ];
  return (
    <View>
      <AmountRow
        {...props}
        id={key}
        name={name}
        trailing={
          several ? (
            <>
              {project.machines.map(({ serverId }) => (
                <Chip key={serverId} theme={theme} label={labelOf(serverId)} />
              ))}
              {split ? (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={`${open ? "Hide" : "Show"} machines for ${name}`}
                  aria-expanded={open}
                  hitSlop={6}
                  onPress={(event) => {
                    event.stopPropagation();
                    onToggle(key);
                  }}
                >
                  <Icon
                    name={open ? "ChevronUp" : "ChevronDown"}
                    size={ICON["3.5"]}
                    color={muted}
                  />
                </Pressable>
              ) : null}
            </>
          ) : null
        }
        detail={details.filter(Boolean).join(" · ")}
        change={rowChange(comparison, "projects", key, project, metric)}
        amount={project}
        color={accent}
      />
      {split && open
        ? project.machines.map((machine) => (
            <View
              key={machine.serverId}
              style={row(0, {
                padding: space(2),
                paddingLeft: space(2) + layout.index,
                borderBottomWidth: 1,
                borderBottomColor: border,
                backgroundColor: container,
              })}
            >
              <View style={{ flex: 1, overflow: "hidden", paddingRight: space(2) }}>
                <Text numberOfLines={1} style={textStyles(theme).body}>
                  {labelOf(machine.serverId)}
                </Text>
                {machine.root ? (
                  <Text numberOfLines={1} style={textStyles(theme).label}>
                    {machine.root}
                  </Text>
                ) : null}
              </View>
              <Figures
                theme={theme}
                columns={amountColumns(layout, metric)}
                values={amountFigures(machine, metric, layout)}
              />
              {onOpen ? <View style={{ width: layout.cue, flexShrink: 0 }} /> : null}
            </View>
          ))
        : null}
    </View>
  );
});

/** A set of keys, and a stable function that puts a key in or takes it out. */
export function useToggleSet() {
  const [keys, setKeys] = useState<ReadonlySet<string>>(() => new Set());
  const toggle = useCallback(
    (key: string) =>
      setKeys((current) => {
        const next = new Set(current);
        if (!next.delete(key)) next.add(key);
        return next;
      }),
    [],
  );
  return [keys, toggle] as const;
}

export interface ProjectTableProps extends AmountTableProps {
  readonly projects: readonly ProjectRow[];
  /** The machines the screen reads; rows name machines only when there is more than one. */
  readonly machines: readonly { readonly serverId: string; readonly label: string }[];
  readonly expandedProjects?: ReadonlySet<string>;
  readonly onToggleProject?: (key: string) => void;
  readonly onOpenProject?: (key: string) => void;
}

export const ProjectTable = memo(function ProjectTable({
  projects,
  machines,
  expandedProjects,
  onToggleProject,
  onOpenProject,
  ...props
}: ProjectTableProps) {
  const [ownExpanded, toggleOwn] = useToggleSet();
  const labels = useMemo(
    () => new Map(machines.map(({ serverId, label }) => [serverId, label])),
    [machines],
  );
  const rows = useMemo(() => rankRows(projects, props.metric), [projects, props.metric]);
  return (
    <AmountTable
      {...props}
      name="Project"
      rows={rows}
      keyOf={({ key }) => key}
      onOpen={onOpenProject}
    >
      {(project, row) => (
        <ProjectItem
          key={project.key}
          {...row}
          project={project}
          machines={labels}
          open={(expandedProjects ?? ownExpanded).has(project.key)}
          onToggle={onToggleProject ?? toggleOwn}
        />
      )}
    </AmountTable>
  );
});

type PeriodRowProps = Pick<AmountRowProps, "theme" | "highlighted" | "onHoverKeyChange"> & {
  readonly entry: PeriodTotals;
  readonly resolution: UsageResolution;
  /** Every period of the window, which decides how much of a date each one must name. */
  readonly periods: readonly string[];
  readonly providers: readonly (keyof PeriodTotals["byProvider"])[];
  readonly layout: ReturnType<typeof periodColumns>;
};

const PeriodRow = memo(function PeriodRow({
  theme,
  entry,
  resolution,
  periods,
  providers,
  layout,
  highlighted,
  onHoverKeyChange,
}: PeriodRowProps) {
  const first = { minWidth: layout.firstMin, flexGrow: 1 };
  return (
    <HoverRow
      theme={theme}
      highlighted={highlighted}
      onHoverChange={(hovered) => onHoverKeyChange?.(entry.period, hovered)}
      style={{
        flexDirection: "row",
        padding: space(2),
        borderBottomWidth: 1,
        borderBottomColor: roles(theme).border,
      }}
    >
      <Text style={[textStyles(theme).body, first]}>
        {formatPeriod(resolution, entry.period, periods)}
      </Text>
      {providers.map((provider) => (
        <Text key={provider} style={figureStyle(theme, layout.provider)}>
          {formatUsd(entry.byProvider[provider]?.costUsd ?? 0)}
        </Text>
      ))}
      <Text style={figureStyle(theme, layout.cost, true)}>{formatUsd(entry.costUsd)}</Text>
      <Text style={figureStyle(theme, layout.tokens)}>{formatTokens(entry.totalTokens)}</Text>
    </HoverRow>
  );
});

export const PeriodTable = memo(function PeriodTable({
  theme,
  overview,
  resolution,
  paging,
  highlightedKeys,
  onHoverKeyChange,
}: Pick<AmountTableProps, "theme" | "highlightedKeys" | "onHoverKeyChange"> & {
  readonly overview: UsageOverview;
  readonly resolution: UsageResolution;
  readonly paging: BreakdownPaging;
}) {
  const [width, onLayout, ref] = useBreakdownWidth("period");
  const layout = periodColumns(width);
  const rows = useMemo(() => breakdownPeriods(overview.periods), [overview]);
  const periods = useMemo(() => overview.periods.map(({ period }) => period), [overview]);
  const providers = useMemo(() => overview.providers.map(({ provider }) => provider), [overview]);
  const pageSizes = periodPageSizes(periods.length);
  return (
    <Table
      theme={theme}
      measured={{ ref, onLayout }}
      layout={layout}
      name={resolution === "hour" ? "Hour" : "Day"}
      columns={[
        ...providers.map((provider) => [PROVIDER_LABELS[provider], layout.provider, true] as const),
        ["Total", layout.cost],
        ["Tokens", layout.tokens],
      ]}
      rows={rows}
      paging={pageSizes ? paging : undefined}
      pageSize={resolvePageSize(paging.pageSize, pageSizes)}
      pageSizes={pageSizes ?? undefined}
    >
      {(entry) => (
        <PeriodRow
          key={entry.period}
          theme={theme}
          entry={entry}
          resolution={resolution}
          periods={periods}
          providers={providers}
          layout={layout}
          highlighted={highlightedKeys?.has(entry.period) ?? false}
          onHoverKeyChange={onHoverKeyChange}
        />
      )}
    </Table>
  );
});
