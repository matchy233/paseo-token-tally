import type { PluginTheme } from "@getpaseo/plugin";
import { Icon } from "@getpaseo/plugin/client/ui";
import { useEffect, useRef, useState } from "react";
import {
  Platform,
  Pressable,
  Text,
  View,
  type GestureResponderEvent,
  type PointerEvent,
  type ViewStyle,
} from "react-native";
import type { UsageMetric } from "./aggregate.js";
import {
  donutSliceAt,
  donutSvg,
  resolveDonutPress,
  type DonutGeometry,
  type DonutSlice,
} from "./donut.js";
import { formatMetric, formatPercent } from "./format.js";
import { drawsSvgImages } from "./platform.js";
import { pressOffset } from "./pointer.js";
import { donutLegendBeside } from "./responsive.js";
import { RADIUS, space, TABULAR, TEXT, WEIGHT } from "./scale.js";
import { textStyles } from "./ui.js";

const DONUT_SIZE = 184;
const INNER_RATIO = 0.66;

export type DonutNoun = "model" | "project";

export interface BreakdownDonutProps {
  readonly theme: PluginTheme;
  readonly metric: UsageMetric;
  readonly geometry: DonutGeometry;
  readonly noun: DonutNoun;
  readonly compact?: boolean;
  readonly activeId: string | null;
  readonly onActiveChange: (id: string | null) => void;
  readonly onClearActive?: (id: string) => void;
  readonly onSelectItem?: (key: string) => void;
}

const NOUN_LABELS: Readonly<Record<DonutNoun, string>> = {
  model: "Model",
  project: "Project",
};

function totalFontStyle(text: string): { readonly fontSize: number; readonly lineHeight: number } {
  if (text.length >= 12) return { fontSize: 13, lineHeight: 18 };
  if (text.length >= 10) return { fontSize: 15, lineHeight: 20 };
  return TEXT.lg;
}

function centerReadout({
  theme,
  metric,
  total,
  activeSlice,
}: {
  readonly theme: PluginTheme;
  readonly metric: UsageMetric;
  readonly total: number;
  readonly activeSlice: DonutSlice | null;
}) {
  const innerWidth = Math.floor(DONUT_SIZE * INNER_RATIO) - 10;
  const totalText = formatMetric(metric, total);
  return (
    <View
      pointerEvents="none"
      style={{
        position: "absolute",
        inset: 0,
        alignItems: "center",
        justifyContent: "center",
      }}
    >
      <View style={{ width: innerWidth, alignItems: "center", gap: 2 }}>
        {activeSlice ? (
          <>
            <Text
              numberOfLines={1}
              style={{
                color: theme.colors.foreground,
                ...TEXT.lg,
                fontWeight: WEIGHT.semibold,
                fontVariant: TABULAR,
              }}
            >
              {formatPercent(activeSlice.share)}
            </Text>
            <Text
              numberOfLines={1}
              style={{
                color: theme.colors.foreground,
                ...TEXT.xs,
                fontWeight: WEIGHT.medium,
                fontVariant: TABULAR,
              }}
            >
              {formatMetric(metric, activeSlice.value)}
            </Text>
            <Text
              numberOfLines={1}
              style={{ color: theme.colors.foregroundMuted, ...TEXT["2xs"], maxWidth: innerWidth }}
            >
              {activeSlice.label}
            </Text>
          </>
        ) : (
          <>
            <Text
              numberOfLines={1}
              style={{
                color: theme.colors.foreground,
                ...totalFontStyle(totalText),
                fontWeight: WEIGHT.semibold,
                fontVariant: TABULAR,
              }}
            >
              {totalText}
            </Text>
            <Text numberOfLines={1} style={{ color: theme.colors.foregroundMuted, ...TEXT["2xs"] }}>
              {metric === "cost" ? "Total cost" : "Total tokens"}
            </Text>
          </>
        )}
      </View>
    </View>
  );
}

function isTouchEvent(event: unknown): boolean {
  if (typeof event !== "object" || event === null || !("nativeEvent" in event)) return false;
  const native = event.nativeEvent;
  if (typeof native !== "object" || native === null) return false;
  return ("pointerType" in native && native.pointerType === "touch") || "touches" in native;
}

function dispatchDonutAction(
  action: ReturnType<typeof resolveDonutPress>,
  onActiveChange: (id: string | null) => void,
  onSelectItem?: (key: string) => void,
) {
  if (action.kind === "clear") onActiveChange(null);
  else if (action.kind === "open") onSelectItem?.(action.itemKey);
  else onActiveChange(action.id);
}

function useDonutPointer({
  slices,
  activeId,
  onActiveChange,
  onSelectItem,
}: {
  readonly slices: readonly DonutSlice[];
  readonly activeId: string | null;
  readonly onActiveChange: (id: string | null) => void;
  readonly onSelectItem?: (key: string) => void;
}) {
  const ringRef = useRef<View>(null);
  const hoveringRef = useRef(false);
  const measureSeqRef = useRef(0);

  const hitAt = (x: number, y: number) =>
    donutSliceAt({ x, y, size: DONUT_SIZE, innerRatio: INNER_RATIO, slices });

  const handlePress = (event: GestureResponderEvent) => {
    const coords = pressOffset(event, ringRef.current);
    const hit = coords ? hitAt(coords.x, coords.y) : null;
    dispatchDonutAction(
      resolveDonutPress({
        hit,
        hoveringRing: hoveringRef.current && !isTouchEvent(event),
        activeId,
      }),
      onActiveChange,
      onSelectItem,
    );
  };

  const handlePointerMove = (event: PointerEvent) => {
    const { pointerType, clientX, clientY } = event.nativeEvent;
    if (pointerType !== "mouse") return;
    hoveringRef.current = true;
    const seq = (measureSeqRef.current += 1);
    ringRef.current?.measureInWindow((left, top) => {
      if (!hoveringRef.current || seq !== measureSeqRef.current) return;
      onActiveChange(hitAt(clientX - left, clientY - top)?.id ?? null);
    });
  };

  const handlePointerLeave = (event: PointerEvent) => {
    if (event.nativeEvent.pointerType === "touch") return;
    hoveringRef.current = false;
    measureSeqRef.current += 1;
    onActiveChange(null);
  };

  return { ringRef, handlePress, handlePointerMove, handlePointerLeave };
}

function webCursor(pointer: boolean): ViewStyle | null {
  return Platform.OS === "web" ? { cursor: pointer ? "pointer" : "auto" } : null;
}

function DonutRing({
  theme,
  metric,
  geometry,
  noun,
  activeId,
  activeSlice,
  onActiveChange,
  onSelectItem,
}: BreakdownDonutProps & { readonly activeSlice: DonutSlice | null }) {
  const pointer = useDonutPointer({
    slices: geometry.slices,
    activeId,
    onActiveChange,
    onSelectItem,
  });
  const svg = donutSvg({
    slices: geometry.slices,
    size: DONUT_SIZE,
    innerRatio: INNER_RATIO,
    separatorColor: theme.colors.surface0,
    activeId,
  });
  const canClickActive = activeSlice?.kind === "item" && Boolean(onSelectItem);
  return (
    <Pressable
      ref={pointer.ringRef}
      tabIndex={-1}
      accessibilityRole="image"
      accessibilityLabel={`${NOUN_LABELS[noun]} share donut chart totaling ${formatMetric(metric, geometry.total)}.`}
      onPress={pointer.handlePress}
      onPointerMove={pointer.handlePointerMove}
      onPointerLeave={pointer.handlePointerLeave}
      style={[
        { width: DONUT_SIZE, height: DONUT_SIZE, alignSelf: "center", flexShrink: 0 },
        webCursor(canClickActive),
      ]}
    >
      <Icon icon={{ svg }} size={DONUT_SIZE} color={theme.colors.foreground} />
      {centerReadout({ theme, metric, total: geometry.total, activeSlice })}
    </Pressable>
  );
}

function DonutFallbackBar({ slices }: { readonly slices: readonly DonutSlice[] }) {
  return (
    <View
      aria-hidden
      style={{ flexDirection: "row", height: 10, gap: 2, borderRadius: 5, overflow: "hidden" }}
    >
      {slices.map((slice) => (
        <View
          key={slice.id}
          style={{
            flexGrow: slice.value,
            flexBasis: 0,
            minWidth: 4,
            backgroundColor: slice.color,
            borderRadius: 2,
          }}
        />
      ))}
    </View>
  );
}

function legendRowStyle(
  theme: PluginTheme,
  compact: boolean,
  highlighted: boolean,
  dimmed: boolean,
): ViewStyle {
  return {
    flexDirection: "row",
    alignItems: "center",
    gap: space(2),
    minHeight: compact ? 36 : 26,
    paddingHorizontal: space(1.5),
    paddingVertical: space(0.5),
    borderRadius: RADIUS.md,
    backgroundColor: highlighted ? theme.colors.surface1 : "transparent",
    opacity: dimmed ? 0.52 : 1,
  };
}

function isKeyTarget(
  value: unknown,
): value is {
  addEventListener: (type: "keydown", listener: (event: KeyboardEvent) => void) => void;
  removeEventListener: (type: "keydown", listener: (event: KeyboardEvent) => void) => void;
} {
  return (
    typeof value === "object" &&
    value !== null &&
    "addEventListener" in value &&
    typeof value.addEventListener === "function" &&
    "removeEventListener" in value &&
    typeof value.removeEventListener === "function"
  );
}

function LegendRow({
  theme,
  metric,
  slice,
  compact,
  highlighted,
  dimmed,
  onActiveChange,
  onClearActive,
  onSelectItem,
}: {
  readonly theme: PluginTheme;
  readonly metric: UsageMetric;
  readonly slice: DonutSlice;
  readonly compact: boolean;
  readonly highlighted: boolean;
  readonly dimmed: boolean;
  readonly onActiveChange: (id: string | null) => void;
  readonly onClearActive: (id: string) => void;
  readonly onSelectItem?: (key: string) => void;
}) {
  const text = textStyles(theme);
  const rowRef = useRef<View>(null);
  // On touch, focus fires before click; snapshot highlighted on pressIn so tap #1 selects instead of toggling off.
  const highlightedAtPressIn = useRef<boolean | null>(null);
  const clickable = slice.kind === "item" && Boolean(onSelectItem);
  const activate = (wasHighlighted: boolean) => {
    if (slice.kind === "item") onSelectItem?.(slice.itemKey);
    else onActiveChange(wasHighlighted ? null : slice.id);
  };
  const activateRef = useRef(activate);
  activateRef.current = activate;
  const highlightedRef = useRef(highlighted);
  highlightedRef.current = highlighted;
  useEffect(() => {
    const node = rowRef.current;
    if (!isKeyTarget(node)) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== " ") return;
      event.preventDefault();
      activateRef.current(highlightedRef.current);
    };
    node.addEventListener("keydown", onKeyDown);
    return () => node.removeEventListener("keydown", onKeyDown);
  }, []);
  const handlePress = () => {
    const wasHighlighted = highlightedAtPressIn.current ?? highlighted;
    highlightedAtPressIn.current = null;
    activate(wasHighlighted);
  };
  return (
    <Pressable
      ref={rowRef}
      role="listitem"
      aria-label={`${slice.label}, ${formatPercent(slice.share)}, ${formatMetric(metric, slice.value)}`}
      accessibilityHint={clickable ? "Open details" : undefined}
      onPressIn={() => {
        highlightedAtPressIn.current = highlighted;
      }}
      onPress={handlePress}
      onHoverIn={() => onActiveChange(slice.id)}
      onHoverOut={() => onClearActive(slice.id)}
      onFocus={() => onActiveChange(slice.id)}
      onBlur={() => onClearActive(slice.id)}
      style={[legendRowStyle(theme, compact, highlighted, dimmed), webCursor(clickable)]}
    >
      <View
        aria-hidden
        style={{
          width: 8,
          height: 8,
          borderRadius: 2,
          backgroundColor: slice.color,
          flexShrink: 0,
        }}
      />
      <Text
        numberOfLines={1}
        style={[
          text.label,
          {
            flex: 1,
            minWidth: 0,
            color: highlighted ? theme.colors.foreground : theme.colors.foregroundMuted,
            fontWeight: highlighted ? WEIGHT.medium : WEIGHT.normal,
          },
        ]}
      >
        {slice.label}
      </Text>
      <Text style={[text.label, { fontVariant: TABULAR, flexShrink: 0 }]}>
        {formatPercent(slice.share)}
      </Text>
      <Text
        style={[
          text.label,
          {
            color: theme.colors.foreground,
            fontWeight: WEIGHT.medium,
            fontVariant: TABULAR,
            minWidth: 52,
            textAlign: "right",
            flexShrink: 0,
          },
        ]}
      >
        {formatMetric(metric, slice.value)}
      </Text>
    </Pressable>
  );
}

const DONUT_LAYOUT = {
  stacked: {
    container: { gap: space(3) },
    legend: { gap: space(0.5) },
  },
  beside: {
    container: { flexDirection: "row" as const, alignItems: "center" as const, gap: space(5) },
    legend: { flex: 1, minWidth: 0, gap: space(0.5) },
  },
} as const;

export function BreakdownDonut(props: BreakdownDonutProps) {
  const {
    theme,
    metric,
    geometry,
    compact = false,
    activeId,
    onActiveChange,
    onClearActive = () => onActiveChange(null),
    onSelectItem,
  } = props;
  const [width, setWidth] = useState(0);
  if (geometry.slices.length === 0 || geometry.total <= 0) return null;
  const activeSlice =
    activeId === null ? null : (geometry.slices.find((slice) => slice.id === activeId) ?? null);
  const layout = DONUT_LAYOUT[drawsSvgImages && donutLegendBeside(width) ? "beside" : "stacked"];
  return (
    <View
      onLayout={(event) => setWidth(Math.floor(event.nativeEvent.layout.width))}
      style={layout.container}
    >
      {drawsSvgImages ? (
        <DonutRing {...props} activeSlice={activeSlice} />
      ) : (
        <DonutFallbackBar slices={geometry.slices} />
      )}
      <View
        role="list"
        aria-label={`${NOUN_LABELS[props.noun]} share breakdown`}
        style={layout.legend}
      >
        {geometry.slices.map((slice) => {
          const highlighted = activeId === slice.id;
          return (
            <LegendRow
              key={slice.id}
              theme={theme}
              metric={metric}
              slice={slice}
              compact={compact}
              highlighted={highlighted}
              dimmed={activeId !== null && !highlighted}
              onActiveChange={onActiveChange}
              onClearActive={onClearActive}
              onSelectItem={onSelectItem}
            />
          );
        })}
      </View>
    </View>
  );
}
