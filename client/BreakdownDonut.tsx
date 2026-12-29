import type { PluginTheme } from "@getpaseo/plugin";
import { memo, useCallback, useEffect, useMemo, useRef } from "react";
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
  donutActiveSliceSvg,
  donutSliceAt,
  donutSvg,
  resolveDonutPress,
  type DonutGeometry,
  type DonutSlice,
} from "./donut.js";
import { formatMetric, formatPercent } from "./format.js";
import { webElement } from "./dom.js";
import { drawsSvgImages } from "./platform.js";
import { boundingRectOf, pressOffset } from "./pointer.js";
import { donutLegendBeside } from "./responsive.js";
import { RADIUS, space, TABULAR, TEXT, WEIGHT } from "./scale.js";
import { SvgIconLeaf } from "./SvgIconLeaf.js";
import { useBreakdownWidth } from "./breakdownLayout.js";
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
      <View style={{ width: innerWidth, alignItems: "center", gap: 4 }}>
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
  const rectRef = useRef<{ readonly left: number; readonly top: number } | null>(null);
  const listenersAttachedRef = useRef(false);
  const measuringRef = useRef(false);
  const latestPointRef = useRef<{ readonly x: number; readonly y: number } | null>(null);
  const lastEmittedRef = useRef<string | null>(activeId);
  const prevActiveIdRef = useRef<string | null>(activeId);
  if (prevActiveIdRef.current !== activeId) {
    prevActiveIdRef.current = activeId;
    lastEmittedRef.current = activeId;
  }

  const slicesRef = useRef(slices);
  slicesRef.current = slices;
  const activeIdRef = useRef(activeId);
  activeIdRef.current = activeId;
  const onActiveChangeRef = useRef(onActiveChange);
  onActiveChangeRef.current = onActiveChange;
  const onSelectItemRef = useRef(onSelectItem);
  onSelectItemRef.current = onSelectItem;

  const invalidateRect = useCallback(() => {
    rectRef.current = null;
  }, []);

  const detachRectListeners = useCallback(() => {
    if (!listenersAttachedRef.current) return;
    listenersAttachedRef.current = false;
    if (typeof window !== "undefined") {
      window.removeEventListener("scroll", invalidateRect, true);
      window.removeEventListener("resize", invalidateRect);
    }
  }, [invalidateRect]);

  const attachRectListeners = useCallback(() => {
    if (listenersAttachedRef.current || Platform.OS !== "web" || typeof window === "undefined") {
      return;
    }
    listenersAttachedRef.current = true;
    window.addEventListener("scroll", invalidateRect, { capture: true, passive: true });
    window.addEventListener("resize", invalidateRect, { passive: true });
  }, [invalidateRect]);

  useEffect(() => detachRectListeners, [detachRectListeners]);

  const emitActive = useCallback((nextId: string | null) => {
    if (nextId === lastEmittedRef.current) return;
    lastEmittedRef.current = nextId;
    onActiveChangeRef.current(nextId);
  }, []);

  const handlePress = useCallback((event: GestureResponderEvent) => {
    const coords = pressOffset(event, ringRef.current);
    const hit = coords
      ? donutSliceAt({
          x: coords.x,
          y: coords.y,
          size: DONUT_SIZE,
          innerRatio: INNER_RATIO,
          slices: slicesRef.current,
        })
      : null;
    dispatchDonutAction(
      resolveDonutPress({
        hit,
        hoveringRing: hoveringRef.current && !isTouchEvent(event),
        activeId: activeIdRef.current,
      }),
      onActiveChangeRef.current,
      onSelectItemRef.current,
    );
  }, []);

  const handlePointerMove = useCallback(
    (event: PointerEvent) => {
      const { pointerType, clientX, clientY } = event.nativeEvent;
      if (pointerType !== "mouse") return;
      hoveringRef.current = true;
      if (Platform.OS === "web") {
        let rect = rectRef.current;
        if (!rect) {
          const measured = boundingRectOf(ringRef.current);
          if (measured && (measured.width > 0 || measured.height > 0)) {
            rect = { left: measured.left, top: measured.top };
            rectRef.current = rect;
            attachRectListeners();
          }
        }
        if (rect) {
          const hit = donutSliceAt({
            x: clientX - rect.left,
            y: clientY - rect.top,
            size: DONUT_SIZE,
            innerRatio: INNER_RATIO,
            slices: slicesRef.current,
          });
          emitActive(hit?.id ?? null);
          return;
        }
      }
      latestPointRef.current = { x: clientX, y: clientY };
      if (measuringRef.current) return;
      measuringRef.current = true;
      const seq = (measureSeqRef.current += 1);
      ringRef.current?.measureInWindow((left, top) => {
        if (seq !== measureSeqRef.current) return;
        measuringRef.current = false;
        const point = latestPointRef.current;
        latestPointRef.current = null;
        if (!hoveringRef.current || !point) return;
        const hit = donutSliceAt({
          x: point.x - left,
          y: point.y - top,
          size: DONUT_SIZE,
          innerRatio: INNER_RATIO,
          slices: slicesRef.current,
        });
        emitActive(hit?.id ?? null);
      });
    },
    [attachRectListeners, emitActive],
  );

  const handlePointerLeave = useCallback(
    (event: PointerEvent) => {
      if (event.nativeEvent.pointerType === "touch") return;
      hoveringRef.current = false;
      measuringRef.current = false;
      latestPointRef.current = null;
      rectRef.current = null;
      detachRectListeners();
      measureSeqRef.current += 1;
      lastEmittedRef.current = null;
      onActiveChangeRef.current(null);
    },
    [detachRectListeners],
  );

  return { ringRef, handlePress, handlePointerMove, handlePointerLeave };
}

function webCursor(pointer: boolean): ViewStyle | null {
  return Platform.OS === "web" ? { cursor: pointer ? "pointer" : "auto" } : null;
}

const DonutRing = memo(function DonutRing({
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
  const baseSvg = useMemo(
    () =>
      donutSvg({
        slices: geometry.slices,
        size: DONUT_SIZE,
        innerRatio: INNER_RATIO,
        separatorColor: theme.colors.surface0,
        activeId: null,
      }),
    [geometry.slices, theme.colors.surface0],
  );
  const activeOverlaySvg = useMemo(
    () =>
      activeSlice
        ? donutActiveSliceSvg({
            slice: activeSlice,
            size: DONUT_SIZE,
            innerRatio: INNER_RATIO,
            separatorColor: theme.colors.surface0,
          })
        : null,
    [activeSlice, theme.colors.surface0],
  );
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
      <View pointerEvents="none" style={{ width: DONUT_SIZE, height: DONUT_SIZE }}>
        <View style={{ opacity: activeSlice ? 0.35 : 1 }}>
          <SvgIconLeaf svg={baseSvg} size={DONUT_SIZE} color={theme.colors.foreground} />
        </View>
        {activeOverlaySvg ? (
          <View
            style={{ position: "absolute", left: 0, top: 0, width: DONUT_SIZE, height: DONUT_SIZE }}
          >
            <SvgIconLeaf svg={activeOverlaySvg} size={DONUT_SIZE} color={theme.colors.foreground} />
          </View>
        ) : null}
      </View>
      {centerReadout({ theme, metric, total: geometry.total, activeSlice })}
    </Pressable>
  );
});

function DonutFallbackBar({ slices }: { readonly slices: readonly DonutSlice[] }) {
  return (
    <View
      aria-hidden
      style={{ flexDirection: "row", height: 10, gap: 4, borderRadius: 5, overflow: "hidden" }}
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
    paddingHorizontal: space(1),
    paddingVertical: space(1),
    borderRadius: RADIUS.md,
    backgroundColor: highlighted ? theme.colors.surface1 : "transparent",
    opacity: dimmed ? 0.52 : 1,
  };
}

const LegendRow = memo(function LegendRow({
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
    const node = webElement(rowRef.current);
    if (!node) return;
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
});

const DONUT_LAYOUT = {
  stacked: {
    container: { gap: space(3) },
    legend: { gap: space(1) },
  },
  beside: {
    container: { flexDirection: "row" as const, alignItems: "center" as const, gap: space(5) },
    legend: { flex: 1, minWidth: 0, gap: space(1) },
  },
} as const;

export const BreakdownDonut = memo(function BreakdownDonut(props: BreakdownDonutProps) {
  const {
    theme,
    metric,
    geometry,
    compact = false,
    activeId,
    onActiveChange,
    onClearActive,
    onSelectItem,
  } = props;
  const fallbackClearActive = useCallback(() => onActiveChange(null), [onActiveChange]);
  const clearActive = onClearActive ?? fallbackClearActive;
  const empty = geometry.slices.length === 0 || geometry.total <= 0;
  const [width, onContainerLayout, containerRef] = useBreakdownWidth(empty ? "empty" : "donut");
  if (empty) return null;
  const activeSlice =
    activeId === null ? null : (geometry.slices.find((slice) => slice.id === activeId) ?? null);
  const layout = DONUT_LAYOUT[drawsSvgImages && donutLegendBeside(width) ? "beside" : "stacked"];
  return (
    <View
      ref={containerRef}
      onLayout={onContainerLayout}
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
              onClearActive={clearActive}
              onSelectItem={onSelectItem}
            />
          );
        })}
      </View>
    </View>
  );
});
