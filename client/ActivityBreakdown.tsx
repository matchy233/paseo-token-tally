import type { PluginTheme } from "@getpaseo/plugin";
import { memo, useMemo, useState } from "react";
import { type LayoutChangeEvent, Platform, Pressable, Text, type TextStyle, View } from "react-native";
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
import { formatCount, formatPercent, formatTokens } from "./format.js";
import { isDarkColor } from "./glass.js";
import { Pager } from "./Pager.js";
import { type BreakdownPaging, DEFAULT_PAGE_SIZE, paginate } from "./pagination.js";
import { ProviderMark } from "./providers.js";
import { type TableColumns, tableColumns, tableMode } from "./responsive.js";
import { RADIUS, TABULAR, TEXT, WEIGHT } from "./scale.js";
import { HoverRow, Segmented, textStyles, useMeasuredWidth } from "./ui.js";

const POINTER = Platform.OS === "web" ? ({ cursor: "pointer" } as const) : null;

const LIGHT_KIND_COLORS: Record<ActivityKind, string> = {
  tool: "#2563eb",
  skill: "#9333ea",
  mcp: "#0d9488",
  subagent: "#ea580c",
};

const DARK_KIND_COLORS: Record<ActivityKind, string> = {
  tool: "#60a5fa",
  skill: "#c084fc",
  mcp: "#2dd4bf",
  subagent: "#fb923c",
};

export function activityKindColor(theme: PluginTheme, kind: ActivityKind): string {
  return (isDarkColor(theme.colors.surface0) ? DARK_KIND_COLORS : LIGHT_KIND_COLORS)[kind];
}

function useTableColumns(compact: boolean): [TableColumns, (event: LayoutChangeEvent) => void] {
  const [width, onLayout] = useMeasuredWidth("breakdown-table");
  return [tableColumns(tableMode(width, compact)), onLayout];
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

function KindBadge({ theme, kind }: { readonly theme: PluginTheme; readonly kind: ActivityKind }) {
  const accent = activityKindColor(theme, kind);
  return (
    <View
      style={{
        paddingHorizontal: 6,
        paddingVertical: 1,
        borderRadius: RADIUS.full,
        borderWidth: 1,
        borderColor: theme.colors.border,
        backgroundColor: theme.colors.surface1,
        flexDirection: "row",
        alignItems: "center",
        gap: 4,
        flexShrink: 0,
      }}
    >
      <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: accent }} />
      <Text style={[textStyles(theme).label, { ...TEXT["2xs"] }]}>
        {ACTIVITY_KIND_SINGULAR[kind]}
      </Text>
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

export interface ActivityKindSummaryProps {
  readonly theme: PluginTheme;
  readonly summary: ActivitySummary;
  readonly activeKind: ActivityKindFilter;
  readonly onSelectKind: (kind: ActivityKindFilter) => void;
  readonly sortBy?: ActivitySortBy;
}

function formatEstTokens(tokens: number): string {
  return tokens > 0 ? `~${formatTokens(tokens)}` : "—";
}

/** Aside bar breakdown of Tools / Skills / MCP / Subagents; clicking a row filters the table. */
export const ActivityKindSummary = memo(function ActivityKindSummary({
  theme,
  summary,
  activeKind,
  onSelectKind,
  sortBy = "calls",
}: ActivityKindSummaryProps) {
  const text = textStyles(theme);
  const byTokens = sortBy === "tokens" && summary.totalEstTokens > 0;
  const peak = ACTIVITY_KIND_ORDER.reduce(
    (max, kind) => Math.max(max, byTokens ? summary.byKind[kind].estTokens : summary.byKind[kind].calls),
    0,
  );
  const errorRate = summary.totalCalls > 0 ? summary.totalErrors / summary.totalCalls : 0;

  const subtitleParts = byTokens
    ? [
        `~${formatTokens(summary.totalEstTokens)} est. tokens`,
        `${formatCount(summary.totalCalls)} calls`,
      ]
    : [
        `${formatCount(summary.totalCalls)} calls`,
        ...(summary.totalEstTokens > 0 ? [`~${formatTokens(summary.totalEstTokens)} tok`] : []),
        ...(summary.totalErrors > 0
          ? [`${formatCount(summary.totalErrors)} errors (${formatPercent(errorRate)})`]
          : []),
      ];

  return (
    <View style={{ gap: 12 }}>
      <View style={{ gap: 2 }}>
        <Text style={[text.body, { fontWeight: WEIGHT.medium }]}>By category</Text>
        <Text style={text.label}>{subtitleParts.join(" · ")}</Text>
      </View>
      <View accessibilityRole="list" aria-label="Activity by category" style={{ gap: 10 }}>
        {ACTIVITY_KIND_ORDER.map((kind) => {
          const entry = summary.byKind[kind];
          const selected = activeKind === kind;
          const color = activityKindColor(theme, kind);
          const metricValue = byTokens ? entry.estTokens : entry.calls;
          const ratio = peak > 0 ? metricValue / peak : 0;
          const figureLabel = byTokens
            ? entry.estTokens > 0
              ? `~${formatTokens(entry.estTokens)} · ${formatPercent(entry.tokenShare)}`
              : "—"
            : `${formatCount(entry.calls)} · ${formatPercent(entry.share)}`;
          return (
            <Pressable
              key={kind}
              accessibilityRole="button"
              accessibilityState={{ selected }}
              accessibilityLabel={`${ACTIVITY_KIND_LABELS[kind]}: ${formatCount(entry.calls)} calls${
                entry.estTokens > 0 ? `, ~${formatTokens(entry.estTokens)} estimated tokens` : ""
              }`}
              onPress={() => onSelectKind(selected ? "all" : kind)}
              style={[
                POINTER,
                {
                  gap: 4,
                  paddingHorizontal: 8,
                  paddingVertical: 6,
                  borderRadius: RADIUS.md,
                  borderWidth: 1,
                  borderColor: selected ? color : "transparent",
                  backgroundColor: selected ? theme.colors.surface1 : "transparent",
                },
              ]}
            >
              <View
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: 8,
                }}
              >
                <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                  <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: color }} />
                  <Text style={text.body}>{ACTIVITY_KIND_LABELS[kind]}</Text>
                </View>
                <Text style={[text.label, { fontVariant: TABULAR }]}>{figureLabel}</Text>
              </View>
              <View
                aria-hidden
                style={{
                  width: "100%",
                  height: 6,
                  borderRadius: RADIUS.full,
                  backgroundColor: theme.colors.surface1,
                  overflow: "hidden",
                }}
              >
                {metricValue > 0 ? (
                  <View
                    style={{
                      height: 6,
                      borderRadius: RADIUS.full,
                      minWidth: 6,
                      width: `${Math.max(0, Math.min(100, ratio * 100))}%`,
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

function rowDetail(row: ActivityRow): string {
  const parts: string[] = [];
  if (row.estInputTokens > 0 && row.estOutputTokens > 0) {
    parts.push(`~${formatTokens(row.estInputTokens)} in / ~${formatTokens(row.estOutputTokens)} out`);
  } else if (row.estInputTokens > 0) {
    parts.push(`~${formatTokens(row.estInputTokens)} in`);
  } else if (row.estOutputTokens > 0) {
    parts.push(`~${formatTokens(row.estOutputTokens)} out`);
  }
  if (row.errors > 0) {
    parts.push(`${formatCount(row.errors)} ${row.errors === 1 ? "error" : "errors"} (${formatPercent(row.errorRate)})`);
  }
  if (row.avgDurationMs !== null) {
    parts.push(`avg ${formatDurationMs(row.avgDurationMs)}`);
  }
  return parts.join(" · ");
}

const WIDE_CALLS_WIDTH = 76;
const WIDE_TOKENS_WIDTH = 84;
const WIDE_SHARE_WIDTH = 68;
const WIDE_ERRORS_WIDTH = 64;
const MEDIUM_CALLS_WIDTH = 72;
const MEDIUM_TOKENS_WIDTH = 80;

const ACTIVITY_FILTER_OPTIONS: readonly {
  readonly value: ActivityKindFilter;
  readonly label: string;
}[] = [
  { value: "all", label: "All" },
  ...ACTIVITY_KIND_ORDER.map((kind) => ({
    value: kind,
    label: ACTIVITY_KIND_LABELS[kind],
  })),
];

const ACTIVITY_SORT_OPTIONS: readonly {
  readonly value: ActivitySortBy;
  readonly label: string;
}[] = [
  { value: "calls", label: "Calls" },
  { value: "tokens", label: "~Tokens" },
];

export const ActivityBreakdownTable = memo(function ActivityBreakdownTable({
  theme,
  compact,
  summary,
  kindFilter,
  onKindFilterChange,
  sortBy: controlledSortBy,
  onSortByChange,
  paging,
  modelFiltered = false,
}: ActivityBreakdownTableProps) {
  const [columns, onLayout] = useTableColumns(compact);
  const [uncontrolledSortBy, setUncontrolledSortBy] = useState<ActivitySortBy>("calls");
  const sortBy = controlledSortBy ?? uncontrolledSortBy;
  const setSortBy = onSortByChange ?? setUncontrolledSortBy;
  const text = textStyles(theme);
  const hasTokens = summary.totalEstTokens > 0;
  const effectiveSortBy: ActivitySortBy = hasTokens ? sortBy : "calls";
  const rows = useMemo(
    () => filterActivityRows(summary.rows, kindFilter, effectiveSortBy),
    [summary.rows, kindFilter, effectiveSortBy],
  );
  const peak = useMemo(
    () =>
      rows.reduce(
        (max, row) => Math.max(max, effectiveSortBy === "tokens" ? row.estTokens : row.calls),
        0,
      ),
    [rows, effectiveSortBy],
  );
  const page = paging?.page ?? 1;
  const pageSize = paging?.pageSize ?? DEFAULT_PAGE_SIZE;
  const slice = useMemo(() => paginate(rows, page, pageSize), [rows, page, pageSize]);

  const headerCell = (width: number | undefined, align: "left" | "right"): TextStyle => ({
    ...text.label,
    width,
    flexShrink: width === undefined ? 1 : 0,
    textAlign: align,
    paddingVertical: 8,
  });

  return (
    <View onLayout={onLayout} style={{ gap: 10, flexGrow: 1 }}>
      <View
        style={{
          flexDirection: "row",
          flexWrap: "wrap",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 8,
        }}
      >
        <Segmented
          theme={theme}
          label="Activity category"
          value={kindFilter}
          onChange={onKindFilterChange}
          options={ACTIVITY_FILTER_OPTIONS}
        />
        <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
          {hasTokens ? (
            <Segmented
              theme={theme}
              label="Sort activity"
              value={effectiveSortBy}
              onChange={setSortBy}
              options={ACTIVITY_SORT_OPTIONS}
            />
          ) : null}
          {modelFiltered ? (
            <Text style={text.label}>Not filtered by model.</Text>
          ) : null}
        </View>
      </View>

      <View style={{ flexGrow: 1 }}>
        <View
          style={{
            flexDirection: "row",
            alignItems: "center",
            borderBottomWidth: 1,
            borderBottomColor: theme.colors.border,
            paddingHorizontal: 8,
          }}
        >
          <Text style={headerCell(columns.index, "left")}>#</Text>
          <Text style={{ ...headerCell(undefined, "left"), flex: 1, minWidth: 0 }}>
            {kindFilter === "all" ? "Tool / Skill" : ACTIVITY_KIND_LABELS[kindFilter]}
          </Text>
          {columns.mode === "narrow" ? (
            <Text style={headerCell(columns.figure, "right")}>
              {effectiveSortBy === "tokens" ? "~Tokens" : "Calls"}
            </Text>
          ) : columns.mode === "medium" ? (
            <>
              <Text style={headerCell(MEDIUM_CALLS_WIDTH, "right")}>Calls</Text>
              <Text style={headerCell(MEDIUM_TOKENS_WIDTH, "right")}>~Tokens</Text>
            </>
          ) : (
            <>
              <Text style={headerCell(WIDE_CALLS_WIDTH, "right")}>Calls</Text>
              <Text style={headerCell(WIDE_TOKENS_WIDTH, "right")}>~Tokens</Text>
              <Text style={headerCell(WIDE_SHARE_WIDTH, "right")}>Share</Text>
              <Text style={headerCell(WIDE_ERRORS_WIDTH, "right")}>Errors</Text>
            </>
          )}
        </View>

        {!summary.available ? (
          <Text style={[text.muted, { textAlign: "center", paddingVertical: 24 }]}>
            Tool and skill activity requires an updated host daemon.
          </Text>
        ) : rows.length === 0 ? (
          <Text style={[text.muted, { textAlign: "center", paddingVertical: 24 }]}>
            No tool, skill, or MCP activity in this window.
          </Text>
        ) : (
          slice.rows.map((row, index) => {
            const detail = rowDetail(row);
            const color = activityKindColor(theme, row.kind);
            const hasErrors = row.errors > 0;
            const barValue = effectiveSortBy === "tokens" ? row.estTokens : row.calls;
            const activeShare = effectiveSortBy === "tokens" ? row.tokenShare : row.share;
            return (
              <HoverRow
                key={row.key}
                theme={theme}
                accessibilityLabel={row.displayName}
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  paddingHorizontal: 8,
                  paddingVertical: 10,
                  borderBottomWidth: 1,
                  borderBottomColor: theme.colors.border,
                }}
              >
                <Text
                  style={[text.label, { width: columns.index, flexShrink: 0, fontVariant: TABULAR }]}
                >
                  {slice.start + index}
                </Text>
                <View style={{ flex: 1, minWidth: 0, overflow: "hidden", paddingRight: 8, gap: 2 }}>
                  <View
                    style={{
                      flexDirection: "row",
                      alignItems: "center",
                      flexWrap: "wrap",
                      gap: 6,
                      minWidth: 0,
                    }}
                  >
                    <View
                      style={{
                        flexDirection: "row",
                        alignItems: "center",
                        gap: 4,
                        flexShrink: 0,
                      }}
                    >
                      {row.providers.map((provider) => (
                        <ProviderMark key={provider} provider={provider} size={13} theme={theme} />
                      ))}
                    </View>
                    <Text numberOfLines={1} style={[text.body, { flexShrink: 1, minWidth: 0 }]}>
                      {row.displayName}
                    </Text>
                    {kindFilter === "all" ? <KindBadge theme={theme} kind={row.kind} /> : null}
                  </View>
                  {detail ? (
                    <Text numberOfLines={1} style={text.label}>
                      {detail}
                    </Text>
                  ) : null}
                  <ShareLine value={barValue} peak={peak} color={color} />
                </View>

                {columns.mode === "narrow" ? (
                  <View style={{ width: columns.figure, flexShrink: 0, alignItems: "flex-end", gap: 1 }}>
                    <Text
                      numberOfLines={1}
                      style={[text.body, { color: theme.colors.foreground, fontVariant: TABULAR }]}
                    >
                      {effectiveSortBy === "tokens"
                        ? formatEstTokens(row.estTokens)
                        : formatCount(row.calls)}
                    </Text>
                    <Text numberOfLines={1} style={[text.label, { fontVariant: TABULAR }]}>
                      {effectiveSortBy === "tokens"
                        ? `${formatCount(row.calls)} calls`
                        : row.estTokens > 0
                          ? formatEstTokens(row.estTokens)
                          : formatPercent(row.share)}
                    </Text>
                  </View>
                ) : columns.mode === "medium" ? (
                  <>
                    <Text
                      numberOfLines={1}
                      style={figureStyle(theme, MEDIUM_CALLS_WIDTH, effectiveSortBy === "calls")}
                    >
                      {formatCount(row.calls)}
                    </Text>
                    <Text
                      numberOfLines={1}
                      style={figureStyle(theme, MEDIUM_TOKENS_WIDTH, effectiveSortBy === "tokens")}
                    >
                      {formatEstTokens(row.estTokens)}
                    </Text>
                  </>
                ) : (
                  <>
                    <Text
                      numberOfLines={1}
                      style={figureStyle(theme, WIDE_CALLS_WIDTH, effectiveSortBy === "calls")}
                    >
                      {formatCount(row.calls)}
                    </Text>
                    <Text
                      numberOfLines={1}
                      style={figureStyle(theme, WIDE_TOKENS_WIDTH, effectiveSortBy === "tokens")}
                    >
                      {formatEstTokens(row.estTokens)}
                    </Text>
                    <Text numberOfLines={1} style={figureStyle(theme, WIDE_SHARE_WIDTH)}>
                      {formatPercent(activeShare)}
                    </Text>
                    <Text
                      numberOfLines={1}
                      style={[
                        figureStyle(theme, WIDE_ERRORS_WIDTH),
                        hasErrors ? { color: theme.colors.statusDanger } : null,
                      ]}
                    >
                      {hasErrors ? formatCount(row.errors) : "—"}
                    </Text>
                  </>
                )}
              </HoverRow>
            );
          })
        )}

        {hasTokens && rows.length > 0 ? (
          <Text style={[text.label, { paddingHorizontal: 8, paddingTop: 8 }]}>
            ~Tokens estimates tool input and output payload size (~chars / 4).
          </Text>
        ) : null}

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
    </View>
  );
});
