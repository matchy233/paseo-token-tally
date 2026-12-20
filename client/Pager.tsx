import type { PluginTheme } from "@getpaseo/plugin";
import { Icon } from "@getpaseo/plugin/client/ui";
import { useEffect, useState } from "react";
import { Platform, Pressable, Text, View } from "react-native";
import { formatCount } from "./format.js";
import {
  PAGE_SIZES,
  type PageSize,
  type PageSlice,
  resolvePageSize,
  shouldShowPager,
} from "./pagination.js";
import { ICON, RADIUS, roles, space, TABULAR, TEXT, WEIGHT } from "./scale.js";
import { Segmented, type SegmentOption } from "./ui.js";

type PageSizeKey = "5" | "10" | "20" | "50" | "all";

const SIZE_OPTIONS: readonly SegmentOption<PageSizeKey>[] = [
  { value: "5", label: "5" },
  { value: "10", label: "10" },
  { value: "20", label: "20" },
  { value: "50", label: "50" },
  { value: "all", label: "All" },
];

const PAGE_SIZE_BY_KEY: Record<PageSizeKey, PageSize> = {
  "5": 5,
  "10": 10,
  "20": 20,
  "50": 50,
  all: "all",
};

const KEY_BY_PAGE_SIZE: Record<PageSize, PageSizeKey> = {
  5: "5",
  10: "10",
  20: "20",
  50: "50",
  all: "all",
};

function PageButton({
  theme,
  label,
  accessibilityLabel,
  icon,
  iconSide,
  disabled,
  onPress,
}: {
  readonly theme: PluginTheme;
  readonly label: string;
  readonly accessibilityLabel: string;
  readonly icon: "ChevronLeft" | "ChevronRight";
  readonly iconSide: "left" | "right";
  readonly disabled: boolean;
  readonly onPress: () => void;
}) {
  const [hovered, setHovered] = useState(false);
  const role = roles(theme);
  const active = hovered && !disabled;
  const chevron = <Icon name={icon} size={ICON["3.5"]} color={role.muted} />;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      disabled={disabled}
      onPress={onPress}
      onHoverIn={() => setHovered(true)}
      onHoverOut={() => setHovered(false)}
      style={[
        {
          height: space(7),
          flexDirection: "row",
          alignItems: "center",
          gap: space(1),
          paddingHorizontal: space(2),
          borderRadius: RADIUS.lg,
          borderWidth: 1,
          borderColor: role.border,
          backgroundColor: active ? role.highlight : role.popover,
          opacity: disabled ? 0.45 : 1,
        },
        Platform.OS === "web" && !disabled ? { cursor: "pointer" } : null,
      ]}
    >
      {iconSide === "left" ? chevron : null}
      <Text style={{ color: role.foreground, ...TEXT.xs, fontWeight: WEIGHT.medium }}>
        {label}
      </Text>
      {iconSide === "right" ? chevron : null}
    </Pressable>
  );
}

export function PageSizeControl({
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
  const sizeOptions = SIZE_OPTIONS.filter((option) =>
    options.includes(PAGE_SIZE_BY_KEY[option.value]),
  );
  const activeSize = resolvePageSize(pageSize, options);
  return (
    <Segmented
      theme={theme}
      label="Rows per page"
      options={sizeOptions}
      value={KEY_BY_PAGE_SIZE[activeSize]}
      onChange={(key) => onPageSizeChange(PAGE_SIZE_BY_KEY[key])}
    />
  );
}

export function Pager({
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
  useEffect(() => {
    if (page !== undefined && slice.page !== page) onPageChange(slice.page);
  }, [page, slice.page, onPageChange]);
  if (!shouldShowPager(slice.total)) return null;
  const role = roles(theme);
  return (
    <View
      style={{
        marginTop: "auto",
        flexDirection: "row",
        flexWrap: "wrap",
        alignItems: "center",
        justifyContent: "space-between",
        gap: space(3),
        paddingTop: space(3),
        paddingHorizontal: space(2),
      }}
    >
      <Text style={{ color: role.muted, ...TEXT.xs, fontVariant: TABULAR }}>
        {`Showing ${formatCount(slice.start)}\u2013${formatCount(slice.end)} of ${formatCount(slice.total)}`}
      </Text>
      <View
        style={{
          flexDirection: "row",
          flexWrap: "wrap",
          alignItems: "center",
          gap: space(2),
          maxWidth: "100%",
          minWidth: 0,
        }}
      >
        {showPageSize ? (
          <PageSizeControl
            theme={theme}
            pageSize={pageSize}
            options={options}
            onPageSizeChange={onPageSizeChange}
          />
        ) : null}
        <View style={{ flexDirection: "row", alignItems: "center", gap: space(1.5) }}>
          <PageButton
            theme={theme}
            label="Prev"
            accessibilityLabel="Previous page"
            icon="ChevronLeft"
            iconSide="left"
            disabled={slice.page <= 1}
            onPress={() => onPageChange(slice.page - 1)}
          />
          <PageButton
            theme={theme}
            label="Next"
            accessibilityLabel="Next page"
            icon="ChevronRight"
            iconSide="right"
            disabled={slice.page >= slice.pageCount}
            onPress={() => onPageChange(slice.page + 1)}
          />
        </View>
      </View>
    </View>
  );
}
