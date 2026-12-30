// What the charts share: the value under the pointer, its tooltip, and the marks over a plot.
import type { PluginTheme } from "@getpaseo/plugin";
import { memo, type ReactNode, type RefObject, useEffect, useRef, useState } from "react";
import {
  type GestureResponderEvent,
  type LayoutChangeEvent,
  Platform,
  type PointerEvent,
  Pressable,
  Text,
  View,
  type ViewStyle,
} from "react-native";
import {
  chartCanvasSide,
  periodIndexAt,
  type Point,
  type Size,
  tooltipPlacement,
} from "./chart.js";
import { boundingRectOf, pressOffset } from "./pointer.js";
import { GAP, roles, space } from "./scale.js";
import { COVER, font, INSPECTABLE, row, spread } from "./style.js";
import { floatingSurface } from "./surfaces.js";
import { SvgIconLeaf } from "./SvgIconLeaf.js";

/** Where the pointer is, relative to the plot's top-left corner, and what lies under it. */
export interface Pointer extends Point {
  readonly index: number;
}

/** Reports where the mouse is over the view of `ref`, relative to its top-left corner. */
export function useMouse(ref: RefObject<View | null>, onMove: (point: Point) => void) {
  const last = useRef<Point | null>(null);
  const measuring = useRef(false);
  return {
    move: ({ nativeEvent: { clientX: x, clientY: y } }: PointerEvent) => {
      const rect = Platform.OS === "web" ? boundingRectOf(ref.current) : null;
      if (rect && (rect.width > 0 || rect.height > 0)) {
        onMove({ x: x - rect.left, y: y - rect.top });
        return;
      }
      // Native measures asynchronously, so one measurement at a time serves the latest position.
      last.current = { x, y };
      if (measuring.current) return;
      measuring.current = true;
      ref.current?.measureInWindow((left, top) => {
        measuring.current = false;
        const at = last.current;
        if (at) onMove({ x: at.x - left, y: at.y - top });
      });
    },
    leave: () => {
      last.current = null;
      measuring.current = false;
    },
  };
}

const samePointer = (a: Pointer | null, b: Pointer | null) =>
  a?.index === b?.index &&
  Math.round(a?.x ?? 0) === Math.round(b?.x ?? 0) &&
  Math.round(a?.y ?? 0) === Math.round(b?.y ?? 0);

/**
 * Which value a chart shows, and where its tooltip sits: the one under a hovering mouse, else the
 * one a tap pinned. A mouse click never pins, so values leave with the mouse, as in T3. A new
 * `resetKey` lets both go.
 */
export function useChartPointer({
  width,
  count,
  layout,
  insetX,
  resetKey,
  onLayout,
}: {
  readonly width: number;
  readonly count: number;
  readonly layout: "points" | "slots";
  readonly insetX?: number;
  readonly resetKey: string;
  readonly onLayout: (event: LayoutChangeEvent) => void;
}) {
  const [pinned, setPinned] = useState<Pointer | null>(null);
  const [hovered, setHovered] = useState<Pointer | null>(null);
  const ref = useRef<View>(null);

  const pointerAt = ({ x, y }: Point): Pointer | null => {
    const index = periodIndexAt(x, width, count, layout, insetX);
    return index === null ? null : { index, x, y };
  };
  const mouse = useMouse(ref, (point) => {
    const next = pointerAt(point);
    setHovered((shown) => (samePointer(shown, next) ? shown : next));
  });
  const leave = () => {
    mouse.leave();
    setHovered(null);
  };
  useEffect(() => {
    leave();
    setPinned(null);
  }, [resetKey]);

  return {
    shown: hovered ?? pinned,
    plot: { ref, onLayout },
    handlers: {
      onPress: (event: GestureResponderEvent) => {
        const point = hovered ? null : pressOffset(event, ref.current);
        if (!point) return;
        const tapped = pointerAt(point);
        setPinned((shown) => (shown?.index === tapped?.index ? null : tapped));
      },
      onPointerMove: (event: PointerEvent) => {
        if (event.nativeEvent.pointerType !== "touch") mouse.move(event);
      },
      onPointerLeave: leave,
    },
  };
}

/**
 * The area a chart draws in, which shows the value under the pointer. With a `testID` the pointer
 * target lies over the drawing.
 */
export function PlotArea({
  pointer: { plot, handlers },
  label,
  testID,
  style,
  tooltip,
  children,
}: {
  readonly pointer: ReturnType<typeof useChartPointer>;
  readonly label: string;
  readonly style: ViewStyle;
  readonly testID?: string;
  readonly tooltip: ReactNode;
  readonly children: ReactNode;
}) {
  const target = { accessibilityRole: "image", accessibilityLabel: label, ...handlers } as const;
  if (testID === undefined) {
    return (
      <Pressable {...plot} {...target} style={[style, INSPECTABLE]}>
        {children}
        {tooltip}
      </Pressable>
    );
  }
  return (
    <View {...plot} testID={testID} style={style}>
      {children}
      <Pressable {...target} style={[COVER, INSPECTABLE]} />
      {tooltip}
    </View>
  );
}

const TOOLTIP_WIDTH = { usage: 144, plan: 160, window: 164, cycle: 168 };

/**
 * T3's chart tooltip: frosted, and beside the pointer. Its content is a memo component, so a pointer
 * that moves within one period only moves the box.
 */
export function ChartTooltip({
  theme,
  pointer,
  plot,
  variant,
  children,
}: {
  readonly theme: PluginTheme;
  readonly pointer: Point;
  readonly plot: Size;
  readonly variant: keyof typeof TOOLTIP_WIDTH;
  readonly children: ReactNode;
}) {
  const role = roles(theme);
  const [size, setSize] = useState<Size | null>(null);
  const usage = variant === "usage";
  return (
    <View
      pointerEvents="none"
      onLayout={({ nativeEvent: { layout } }) => {
        const { width, height } = layout;
        setSize((last) =>
          last?.width === width && last.height === height ? last : { width, height },
        );
      }}
      style={{
        position: "absolute",
        zIndex: 20,
        ...tooltipPlacement(pointer, size ?? { width: 0, height: 0 }, plot),
        opacity: size ? 1 : 0,
        minWidth: Math.min(TOOLTIP_WIDTH[variant], plot.width),
        maxWidth: plot.width,
        padding: space(2),
        ...floatingSurface(role, usage || variant === "plan" ? "chart" : "inlineChart"),
        gap: usage ? 0 : GAP.inline,
      }}
    >
      {children}
    </View>
  );
}

/** One line of a tooltip: a mark and a name, and the value at the other end. */
export function TooltipRow({
  theme,
  mark,
  label,
  gap = GAP.related,
  style,
  children,
}: {
  readonly theme: PluginTheme;
  readonly mark?: ReactNode;
  readonly label: string;
  readonly gap?: number;
  readonly style?: ViewStyle;
  readonly children: ReactNode;
}) {
  const name = <Text style={font(roles(theme).muted, "xs")}>{label}</Text>;
  return (
    <View style={spread(gap, style)}>
      {mark ? (
        <View style={row(GAP.inline)}>
          {mark}
          {name}
        </View>
      ) : (
        name
      )}
      {children}
    </View>
  );
}

/** A round mark, at a point of the plot when `at` is given; a square one with a smaller `radius`. */
export function Dot({
  at,
  size = 8,
  radius = size / 2,
  opacity,
  fill,
  edge,
  border = 0,
  testID,
}: {
  readonly at?: Point;
  readonly size?: number;
  readonly radius?: number;
  readonly opacity?: number;
  readonly fill: string;
  readonly edge?: string;
  readonly border?: number;
  readonly testID?: string;
}) {
  return (
    <View
      testID={testID}
      pointerEvents="none"
      style={{
        ...(at && { position: "absolute", left: at.x - size / 2, top: at.y - size / 2 }),
        width: size,
        height: size,
        borderRadius: radius,
        opacity,
        backgroundColor: fill,
        borderWidth: border,
        borderColor: edge,
      }}
    />
  );
}

/** A 1px line down the plot at `x`. */
export function UprightLine({
  x,
  color,
  top = 0,
  testID,
}: {
  readonly x: number;
  readonly color: string;
  readonly top?: number;
  readonly testID?: string;
}) {
  return (
    <View
      testID={testID}
      pointerEvents="none"
      style={{
        position: "absolute",
        left: x - 0.5,
        top,
        bottom: 0,
        width: 1,
        backgroundColor: color,
      }}
    />
  );
}

/** Square drawings, stacked and cropped to the plot, so their coordinates are the plot's pixels. */
export const SvgPlotLayer = memo(function SvgPlotLayer({
  width,
  height,
  svgs,
  color,
}: Size & { readonly svgs: readonly string[]; readonly color: string }) {
  const side = chartCanvasSide({ width, height });
  return (
    <View pointerEvents="none" style={{ width, height, overflow: "hidden" }}>
      {svgs.map((svg, index) => (
        <View key={index} style={{ position: "absolute", top: 0, left: 0 }}>
          <SvgIconLeaf svg={svg} size={side} color={color} />
        </View>
      ))}
    </View>
  );
});
