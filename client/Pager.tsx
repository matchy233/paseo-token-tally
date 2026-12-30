import type { PluginTheme } from "@getpaseo/plugin";
import { Icon } from "@getpaseo/plugin/client/ui";
import { memo, useCallback, useEffect, useMemo } from "react";
import { Text, View } from "react-native";
import { formatCount } from "./format.js";
import {
  PAGE_SIZES,
  type PageSize,
  type PageSlice,
  resolvePageSize,
  shouldShowPager,
} from "./pagination.js";
import { GAP, ICON, roles, space } from "./scale.js";
import { figures, row, spread } from "./style.js";
import { Button, Segmented } from "./ui.js";

export const PageSizeControl = memo(function PageSizeControl({
  theme,
  pageSize,
  options = PAGE_SIZES,
  onPageSizeChange,
}: {
  readonly theme: PluginTheme;
  readonly pageSize: PageSize;
  readonly options?: readonly PageSize[];
  readonly onPageSizeChange: (pageSize: PageSize) => void;
}) {
  const sizes = useMemo(
    () =>
      options.map((size) => ({
        value: String(size),
        label: size === "all" ? "All" : String(size),
      })),
    [options],
  );
  const change = useCallback(
    (key: string) => onPageSizeChange(options.find((size) => String(size) === key) ?? "all"),
    [options, onPageSizeChange],
  );
  return (
    <Segmented
      theme={theme}
      label="Rows per page"
      options={sizes}
      value={String(resolvePageSize(pageSize, options))}
      onChange={change}
    />
  );
});

export const Pager = memo(function Pager({
  theme,
  page,
  slice,
  pageSize,
  options = PAGE_SIZES,
  showPageSize = true,
  onPageChange,
  onPageSizeChange,
}: {
  readonly theme: PluginTheme;
  readonly page?: number;
  readonly slice: Pick<PageSlice<unknown>, "page" | "pageCount" | "total" | "start" | "end">;
  readonly pageSize: PageSize;
  readonly options?: readonly PageSize[];
  readonly showPageSize?: boolean;
  readonly onPageChange: (page: number) => void;
  readonly onPageSizeChange: (pageSize: PageSize) => void;
}) {
  const { page: shown, pageCount, total, start, end } = slice;
  useEffect(() => {
    if (page !== undefined && shown !== page) onPageChange(shown);
  }, [page, shown, onPageChange]);
  if (!shouldShowPager(total)) return null;
  const { muted } = roles(theme);
  const chevron = (name: string) => <Icon name={name} size={ICON["3.5"]} color={muted} />;
  return (
    <View
      style={spread(GAP.group, {
        marginTop: "auto",
        flexWrap: "wrap",
        paddingTop: space(3),
        paddingHorizontal: space(2),
      })}
    >
      <Text style={figures(muted, "xs")}>
        {`Showing ${formatCount(start)}\u2013${formatCount(end)} of ${formatCount(total)}`}
      </Text>
      <View style={row(GAP.related, { flexWrap: "wrap", maxWidth: "100%", minWidth: 0 })}>
        {showPageSize ? (
          <PageSizeControl
            theme={theme}
            pageSize={pageSize}
            options={options}
            onPageSizeChange={onPageSizeChange}
          />
        ) : null}
        <View style={row(GAP.inline)}>
          <Button
            theme={theme}
            variant="outline"
            size="compact"
            label="Prev"
            accessibilityLabel="Previous page"
            before={chevron("ChevronLeft")}
            disabled={shown <= 1}
            onPress={() => onPageChange(shown - 1)}
          />
          <Button
            theme={theme}
            variant="outline"
            size="compact"
            label="Next"
            accessibilityLabel="Next page"
            after={chevron("ChevronRight")}
            disabled={shown >= pageCount}
            onPress={() => onPageChange(shown + 1)}
          />
        </View>
      </View>
    </View>
  );
});
