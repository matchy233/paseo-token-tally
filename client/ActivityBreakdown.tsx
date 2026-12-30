import type { PluginTheme } from "@getpaseo/plugin";
import { memo, useMemo, useState } from "react";
import { Pressable, Text, View } from "react-native";
import type { ActivityKind } from "../shared/activity.js";
import {
  ACTIVITY_KIND_LABELS,
  ACTIVITY_KIND_ORDER,
  ACTIVITY_KIND_SINGULAR,
  type ActivityKindFilter,
  type ActivityRow,
  type ActivitySortBy,
  type ActivitySummary,
  filterActivityRows,
  formatDurationMs,
} from "./activity.js";
import { share } from "./aggregate.js";
import { useTableColumns } from "./breakdownLayout.js";
import { formatCount, formatPercent, formatTokens } from "./format.js";
import { counted } from "./modelDetails.js";
import type { BreakdownPaging } from "./pagination.js";
import { chartPalette } from "./palette.js";
import { Dot } from "./plot.js";
import { ProviderMark } from "./providers.js";
import type { TableColumns } from "./responsive.js";
import { GAP, RADIUS, roles, space } from "./scale.js";
import { figures, font, row, spread } from "./style.js";
import { Chip, type FigureColumn, Table, TableRow } from "./table.js";
import { Segmented, textStyles } from "./ui.js";

const activityKindColor = (theme: PluginTheme, kind: ActivityKind) =>
  chartPalette(theme).activity[kind];

const formatEstTokens = (tokens: number) => (tokens > 0 ? `~${formatTokens(tokens)}` : "—");

const parted = (parts: readonly (string | false)[], separator = " · ") =>
  parts.filter(Boolean).join(separator);

export interface ActivityKindSummaryProps {
  readonly theme: PluginTheme;
  readonly summary: ActivitySummary;
  readonly activeKind: ActivityKindFilter;
  readonly onSelectKind: (kind: ActivityKindFilter) => void;
  readonly sortBy?: ActivitySortBy;
}

/** Aside bar breakdown of Tools / Skills / MCP / Subagents; clicking a row filters the table. */
export const ActivityKindSummary = memo(function ActivityKindSummary({
  theme,
  summary: { byKind, totalCalls, totalErrors, totalEstTokens },
  activeKind,
  onSelectKind,
  sortBy = "calls",
}: ActivityKindSummaryProps) {
  const role = roles(theme);
  const text = textStyles(theme);
  const byTokens = sortBy === "tokens" && totalEstTokens > 0;
  const valueOf = (kind: ActivityKind) => byKind[kind][byTokens ? "estTokens" : "calls"];
  const peak = Math.max(...ACTIVITY_KIND_ORDER.map(valueOf));
  const calls = `${formatCount(totalCalls)} calls`;
  const tokens = `~${formatTokens(totalEstTokens)}`;
  const errorRate = formatPercent(share(totalErrors, totalCalls));
  return (
    <View style={{ gap: GAP.group }}>
      <View style={{ gap: GAP.inline }}>
        <Text style={font(role.foreground, "sm", "medium")}>By category</Text>
        <Text style={text.label}>
          {byTokens
            ? `${tokens} est. tokens · ${calls}`
            : parted([
                calls,
                totalEstTokens > 0 && `${tokens} tok`,
                totalErrors > 0 && `${formatCount(totalErrors)} errors (${errorRate})`,
              ])}
        </Text>
      </View>
      <View accessibilityRole="list" aria-label="Activity by category" style={{ gap: GAP.group }}>
        {ACTIVITY_KIND_ORDER.map((kind) => {
          const entry = byKind[kind];
          const value = valueOf(kind);
          const selected = activeKind === kind;
          const color = activityKindColor(theme, kind);
          const label = ACTIVITY_KIND_LABELS[kind];
          const est = formatEstTokens(entry.estTokens);
          return (
            <Pressable
              key={kind}
              accessibilityRole="button"
              accessibilityState={{ selected }}
              accessibilityLabel={`${label}: ${formatCount(entry.calls)} calls${
                entry.estTokens > 0 ? `, ${est} estimated tokens` : ""
              }`}
              onPress={() => onSelectKind(selected ? "all" : kind)}
              style={{
                gap: GAP.inline,
                padding: space(2),
                borderRadius: RADIUS.md,
                borderWidth: 1,
                borderColor: selected ? color : "transparent",
                backgroundColor: selected ? role.hover : "transparent",
              }}
            >
              <View style={spread(GAP.related)}>
                <View style={row(GAP.inline)}>
                  <Dot fill={color} />
                  <Text style={text.body}>{label}</Text>
                </View>
                <Text style={figures(role.muted, "xs")}>
                  {!byTokens
                    ? `${formatCount(entry.calls)} · ${formatPercent(entry.share)}`
                    : parted([est, entry.estTokens > 0 && formatPercent(entry.tokenShare)])}
                </Text>
              </View>
              <View
                aria-hidden
                style={{
                  height: 6,
                  borderRadius: RADIUS.full,
                  backgroundColor: role.container,
                  overflow: "hidden",
                }}
              >
                {value > 0 ? (
                  <View
                    style={{
                      height: 6,
                      borderRadius: RADIUS.full,
                      minWidth: 6,
                      width: `${(value / peak) * 100}%`,
                      backgroundColor: color,
                    }}
                  />
                ) : null}
              </View>
            </Pressable>
          );
        })}
      </View>
    </View>
  );
});

type ActivityFigure = "Calls" | "~Tokens" | "Share" | "Errors";

const MEDIUM_COLUMNS: readonly FigureColumn<ActivityFigure>[] = [
  ["Calls", 72],
  ["~Tokens", 80],
];
const WIDE_COLUMNS: readonly FigureColumn<ActivityFigure>[] = [
  ["Calls", 76],
  ["~Tokens", 84],
  ["Share", 68],
  ["Errors", 64],
];

function activityColumns(
  layout: TableColumns,
  sortBy: ActivitySortBy,
): readonly FigureColumn<ActivityFigure>[] {
  if (layout.mode === "narrow") return [[sortBy === "tokens" ? "~Tokens" : "Calls", layout.figure]];
  return layout.mode === "medium" ? MEDIUM_COLUMNS : WIDE_COLUMNS;
}

const ActivityItem = memo(function ActivityItem({
  theme,
  layout,
  number,
  entry,
  sortBy,
  peak,
  showKind,
}: {
  readonly theme: PluginTheme;
  readonly layout: TableColumns;
  readonly number: number;
  readonly entry: ActivityRow;
  readonly sortBy: ActivitySortBy;
  readonly peak: number;
  readonly showKind: boolean;
}) {
  const role = roles(theme);
  const { displayName, kind, calls, errors, estInputTokens, estOutputTokens, estTokens } = entry;
  const byTokens = sortBy === "tokens";
  const value = byTokens ? estTokens : calls;
  const color = activityKindColor(theme, kind);
  const est = formatEstTokens(estTokens);
  const detail = parted([
    parted(
      [
        estInputTokens > 0 && `~${formatTokens(estInputTokens)} in`,
        estOutputTokens > 0 && `~${formatTokens(estOutputTokens)} out`,
      ],
      " / ",
    ),
    errors > 0 && `${counted(errors, "error")} (${formatPercent(entry.errorRate)})`,
    entry.avgDurationMs !== null && `avg ${formatDurationMs(entry.avgDurationMs)}`,
  ]);
  return (
    <TableRow
      theme={theme}
      layout={layout}
      number={number}
      name={displayName}
      columns={activityColumns(layout, sortBy)}
      values={{
        Calls: {
          text: formatCount(calls),
          strong: !byTokens,
          below: estTokens > 0 ? est : formatPercent(entry.share),
        },
        "~Tokens": { text: est, strong: byTokens, below: `${formatCount(calls)} calls` },
        Share: { text: formatPercent(byTokens ? entry.tokenShare : entry.share) },
        Errors: errors > 0 ? { text: formatCount(errors), color: role.destructive } : { text: "—" },
      }}
      bar={value > 0 ? { value, peak, color } : null}
    >
      <View style={row(GAP.inline, { flexWrap: "wrap", minWidth: 0 })}>
        <View style={row(GAP.inline, { flexShrink: 0 })}>
          {entry.providers.map((provider) => (
            <ProviderMark key={provider} provider={provider} size={13} theme={theme} />
          ))}
        </View>
        <Text
          numberOfLines={1}
          style={font(role.foreground, "sm", undefined, { flexShrink: 1, minWidth: 0 })}
        >
          {displayName}
        </Text>
        {showKind ? (
          <Chip theme={theme} label={ACTIVITY_KIND_SINGULAR[kind]} color={color} />
        ) : null}
      </View>
      {detail ? (
        <Text numberOfLines={1} style={textStyles(theme).label}>
          {detail}
        </Text>
      ) : null}
    </TableRow>
  );
});

const FILTER_OPTIONS = [
  { value: "all", label: "All" },
  ...ACTIVITY_KIND_ORDER.map((kind) => ({ value: kind, label: ACTIVITY_KIND_LABELS[kind] })),
] as const;

const SORT_OPTIONS = [
  { value: "calls", label: "Calls" },
  { value: "tokens", label: "~Tokens" },
] as const;

export interface ActivityBreakdownTableProps {
  readonly theme: PluginTheme;
  readonly compact: boolean;
  readonly summary: ActivitySummary;
  readonly kindFilter: ActivityKindFilter;
  readonly onKindFilterChange: (kind: ActivityKindFilter) => void;
  readonly sortBy?: ActivitySortBy;
  readonly onSortByChange?: (sortBy: ActivitySortBy) => void;
  readonly paging?: BreakdownPaging;
  readonly modelFiltered?: boolean;
}

export const ActivityBreakdownTable = memo(function ActivityBreakdownTable({
  theme,
  compact,
  summary,
  kindFilter,
  onKindFilterChange,
  sortBy: givenSortBy,
  onSortByChange,
  paging,
  modelFiltered = false,
}: ActivityBreakdownTableProps) {
  const { label } = textStyles(theme);
  const [layout, measured] = useTableColumns(compact);
  const [ownSortBy, setOwnSortBy] = useState<ActivitySortBy>("calls");
  const hasTokens = summary.totalEstTokens > 0;
  const sortBy = hasTokens ? (givenSortBy ?? ownSortBy) : "calls";
  const rows = useMemo(
    () => filterActivityRows(summary.rows, kindFilter, sortBy),
    [summary.rows, kindFilter, sortBy],
  );
  const figure = sortBy === "tokens" ? "estTokens" : "calls";
  const peak = rows.reduce((max, entry) => Math.max(max, entry[figure]), 0);
  return (
    <View style={{ gap: GAP.group, flexGrow: 1 }}>
      <View style={spread(GAP.related, { flexWrap: "wrap" })}>
        <Segmented
          theme={theme}
          label="Activity category"
          value={kindFilter}
          onChange={onKindFilterChange}
          options={FILTER_OPTIONS}
        />
        <View style={row(GAP.related, { flexWrap: "wrap" })}>
          {hasTokens ? (
            <Segmented
              theme={theme}
              label="Sort activity"
              value={sortBy}
              onChange={onSortByChange ?? setOwnSortBy}
              options={SORT_OPTIONS}
            />
          ) : null}
          {modelFiltered ? <Text style={label}>Not filtered by model.</Text> : null}
        </View>
      </View>
      <Table
        theme={theme}
        measured={measured}
        layout={layout}
        name={kindFilter === "all" ? "Tool / Skill" : ACTIVITY_KIND_LABELS[kindFilter]}
        columns={activityColumns(layout, sortBy)}
        rows={rows}
        empty={
          summary.available
            ? "No tool, skill, or MCP activity in this window."
            : "Tool and skill activity requires an updated host daemon."
        }
        note={
          hasTokens && rows.length > 0 ? (
            <Text style={[label, { paddingHorizontal: space(2), paddingTop: space(2) }]}>
              ~Tokens estimates tool input and output payload size (~chars / 4).
            </Text>
          ) : null
        }
        paging={paging}
      >
        {(entry, number) => (
          <ActivityItem
            key={entry.key}
            theme={theme}
            layout={layout}
            number={number}
            entry={entry}
            sortBy={sortBy}
            peak={peak}
            showKind={kindFilter === "all"}
          />
        )}
      </Table>
    </View>
  );
});
