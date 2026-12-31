// What the breakdown tables share: a header, rows with a bar and figures, and a pager.
import type { PluginTheme } from "@getpaseo/plugin";
import { Icon } from "@getpaseo/plugin/client/ui";
import { type ComponentProps, type ComponentPropsWithRef, type ReactNode, useMemo } from "react";
import { ScrollView, Text, type TextStyle, View, type ViewStyle } from "react-native";
import { Pager } from "./Pager.js";
import { type BreakdownPaging, DEFAULT_PAGE_SIZE, type PageSize, paginate } from "./pagination.js";
import { Dot } from "./plot.js";
import type { periodColumns, TableColumns } from "./responsive.js";
import { GAP, ICON, RADIUS, roles, space } from "./scale.js";
import { figures, font, row } from "./style.js";
import { HoverRow, textStyles } from "./ui.js";

/**
 * A column of figures: its heading, which also names its figure in a row, its width, and whether a
 * heading too long for it is cut off instead of wrapped.
 */
export type FigureColumn<Name extends string = string> = readonly [
  name: Name,
  width: number,
  oneLine?: true,
];

export interface Figure {
  readonly text: string;
  readonly strong?: boolean;
  readonly color?: string;
  /** The second line where the table has room for only one column. */
  readonly below?: string;
}

export function figureStyle(theme: PluginTheme, width: number, strong = false): TextStyle {
  const { foreground, muted } = roles(theme);
  const layout = { width, flexShrink: 0, textAlign: "right" } as const;
  return figures(strong ? foreground : muted, "sm", undefined, layout);
}

/** The line under a row, and the padding of its cells. */
export const rowStyle = (theme: PluginTheme, paddingVertical = space(2.5)): ViewStyle => ({
  paddingVertical,
  paddingHorizontal: space(2),
  borderBottomWidth: 1,
  borderBottomColor: roles(theme).border,
});

/** What a row is about, behind its marks. */
export const RowName = ({
  theme,
  marks,
  children,
}: {
  readonly theme: PluginTheme;
  readonly marks?: ReactNode;
  readonly children: string;
}) => (
  <View style={row(GAP.related, { flexShrink: 1 })}>
    {marks}
    <Text
      numberOfLines={1}
      style={font(roles(theme).foreground, "sm", undefined, { flexShrink: 1 })}
    >
      {children}
    </Text>
  </View>
);

interface FigureRow<Name extends string> {
  readonly theme: PluginTheme;
  readonly columns: readonly FigureColumn<Name>[];
  readonly values: Readonly<Record<Name, Figure>>;
}

export function Figures<Name extends string>({ theme, columns, values }: FigureRow<Name>) {
  const { foreground, muted } = roles(theme);
  return columns.map(([name, width]) => {
    const { text, strong = false, color, below } = values[name];
    return columns.length > 1 ? (
      <Text
        key={name}
        numberOfLines={1}
        style={[figureStyle(theme, width, strong), color !== undefined && { color }]}
      >
        {text}
      </Text>
    ) : (
      <View key={name} style={{ width, alignItems: "flex-end", gap: space(0.5) }}>
        <Text numberOfLines={1} style={figures(strong ? foreground : muted, "sm")}>
          {text}
        </Text>
        <Text numberOfLines={1} style={figures(muted, "xs")}>
          {below}
        </Text>
      </View>
    );
  });
}

export function Table<Row>({
  theme,
  measured,
  layout,
  name,
  columns,
  interactive = false,
  rows,
  empty = "No activity in this window.",
  note,
  paging,
  pageSize = paging?.pageSize ?? DEFAULT_PAGE_SIZE,
  pageSizes,
  children,
}: {
  readonly theme: PluginTheme;
  /** Follows the width that `layout` depends on. */
  readonly measured: Pick<ComponentPropsWithRef<typeof View>, "ref" | "onLayout">;
  /** Rows have numbers in a layout with room for them; one of periods scrolls sideways instead. */
  readonly layout: TableColumns | ReturnType<typeof periodColumns>;
  readonly name: string;
  readonly columns: readonly FigureColumn[];
  /** Leaves room for the arrow of rows that open something. */
  readonly interactive?: boolean;
  readonly rows: readonly Row[];
  readonly empty?: string;
  readonly note?: ReactNode;
  readonly paging?: BreakdownPaging;
  readonly pageSize?: PageSize;
  readonly pageSizes?: readonly PageSize[];
  /** Draws a row, given its number among those of all pages. */
  readonly children: (row: Row, number: number) => ReactNode;
}) {
  const page = paging?.page ?? 1;
  const slice = useMemo(() => paginate(rows, page, pageSize), [rows, page, pageSize]);
  const { muted, border } = roles(theme);
  const heading = (more: TextStyle) =>
    font(muted, "xs", undefined, { ...more, paddingVertical: space(2) });
  const numbered = "index" in layout;
  const content = (
    <>
      <View
        style={row(0, {
          borderBottomWidth: 1,
          borderBottomColor: border,
          paddingHorizontal: space(2),
        })}
      >
        {numbered ? <Text style={heading({ width: layout.index, flexShrink: 0 })}>#</Text> : null}
        <Text style={heading(numbered ? { flex: 1 } : { minWidth: layout.firstMin, flexGrow: 1 })}>
          {name}
        </Text>
        {columns.map(([title, width, oneLine]) => (
          <Text
            key={title}
            numberOfLines={oneLine && 1}
            style={heading({ width, flexShrink: 0, textAlign: "right" })}
          >
            {title}
          </Text>
        ))}
        {numbered && interactive ? <View style={{ width: layout.cue }} /> : null}
      </View>
      {rows.length === 0 ? (
        <Text style={[textStyles(theme).muted, { textAlign: "center", paddingVertical: space(6) }]}>
          {empty}
        </Text>
      ) : (
        slice.rows.map((entry, index) => children(entry, slice.start + index))
      )}
    </>
  );
  return (
    <View {...measured} style={{ flexGrow: 1 }}>
      {numbered ? (
        content
      ) : (
        <ScrollView horizontal contentContainerStyle={{ flexGrow: 1 }} style={{ flexGrow: 0 }}>
          <View style={{ flexGrow: 1 }}>{content}</View>
        </ScrollView>
      )}
      {note}
      {paging ? (
        <Pager
          theme={theme}
          page={paging.page}
          slice={slice}
          pageSize={pageSize}
          options={pageSizes}
          showPageSize={!paging.hidePageSize}
          onPageChange={paging.onPageChange}
          onPageSizeChange={paging.onPageSizeChange}
        />
      ) : null}
    </View>
  );
}

/** A numbered row: `children` with a bar under them, then the figures. */
export function TableRow<Name extends string>({
  theme,
  layout,
  number,
  name,
  columns,
  values,
  bar,
  children,
  ...press
}: FigureRow<Name> &
  Pick<ComponentProps<typeof HoverRow>, "highlighted" | "onHoverChange" | "onPress"> & {
    readonly layout: TableColumns;
    readonly number: number;
    readonly name: string;
    /** `value` next to that of the largest row. */
    readonly bar: { readonly value: number; readonly peak: number; readonly color: string } | null;
    readonly children: ReactNode;
  }) {
  const { foreground, muted } = roles(theme);
  return (
    <HoverRow theme={theme} accessibilityLabel={name} {...press} style={row(0, rowStyle(theme))}>
      {(active) => (
        <>
          <Text style={figures(muted, "xs", undefined, { width: layout.index, flexShrink: 0 })}>
            {number}
          </Text>
          <View style={{ flex: 1, overflow: "hidden", paddingRight: space(2), gap: space(0.5) }}>
            {children}
            {bar && (
              <View
                aria-hidden
                style={{ marginTop: space(1), height: 2, maxWidth: 192, width: "100%" }}
              >
                {bar.value > 0 ? (
                  <View
                    style={{
                      height: 2,
                      borderRadius: 1,
                      minWidth: 8,
                      width: `${(bar.value / bar.peak) * 100}%`,
                      backgroundColor: bar.color,
                    }}
                  />
                ) : null}
              </View>
            )}
          </View>
          <Figures theme={theme} columns={columns} values={values} />
          {press.onPress ? (
            <View
              aria-hidden
              style={{
                width: layout.cue,
                alignItems: "flex-end",
                opacity: active ? 1 : 0.28,
              }}
            >
              <Icon name="ChevronRight" size={ICON["3.5"]} color={active ? foreground : muted} />
            </View>
          ) : null}
        </>
      )}
    </HoverRow>
  );
}

/** T3's outlined `Badge`, with a dot of `color` before the label when one is given. */
export function Chip({
  theme,
  label,
  color,
}: {
  readonly theme: PluginTheme;
  readonly label: string;
  readonly color?: string;
}) {
  const { muted, border, container } = roles(theme);
  return (
    <View
      style={row(GAP.inline, {
        maxWidth: "100%",
        flexShrink: color === undefined ? 1 : 0,
        paddingHorizontal: space(1) - 1,
        borderRadius: RADIUS.sm,
        borderWidth: 1,
        borderColor: border,
        backgroundColor: container,
      })}
    >
      {color === undefined ? null : <Dot size={6} fill={color} />}
      <Text numberOfLines={1} style={font(muted, "xs", "medium", { flexShrink: 1, maxWidth: 160 })}>
        {label}
      </Text>
    </View>
  );
}
