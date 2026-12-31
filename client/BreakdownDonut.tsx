import type { PluginTheme } from "@getpaseo/plugin";
import { memo, useRef } from "react";
import {
  type GestureResponderEvent,
  type PointerEvent,
  Pressable,
  Text,
  type TextStyle,
  View,
} from "react-native";
import type { UsageMetric } from "./aggregate.js";
import { useBreakdownWidth } from "./breakdownLayout.js";
import type { Point } from "./chart.js";
import {
  donutActiveSliceSvg,
  type DonutGeometry,
  type DonutSlice,
  donutSliceAt,
  donutSvg,
  resolveDonutPress,
} from "./donut.js";
import { formatMetric, formatPercent } from "./format.js";
import { Dot, useMouse } from "./plot.js";
import { pressOffset } from "./pointer.js";
import { donutLegendBeside } from "./responsive.js";
import { GAP, RADIUS, roles, space } from "./scale.js";
import { COVER, figures, font, INSPECTABLE, row } from "./style.js";
import { SvgIconLeaf } from "./SvgIconLeaf.js";
import { CENTERED_STATE } from "./ui.js";

const RING = { size: space(46), innerRatio: 0.66 };
const READOUT_WIDTH = Math.floor(RING.size * RING.innerRatio) - 10;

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

const NOUN_LABELS: Readonly<Record<DonutNoun, string>> = { model: "Model", project: "Project" };

function isTouch({ nativeEvent }: GestureResponderEvent): boolean {
  // A key press on the web comes as the DOM event itself, without a `nativeEvent`.
  const native: object = nativeEvent ?? {};
  return "touches" in native || ("pointerType" in native && native.pointerType === "touch");
}

/** A mouse highlights the slice under it, and a click opens it; a tap has to highlight it first. */
function useRingPointer({
  geometry: { slices },
  activeId,
  onActiveChange,
  onSelectItem,
}: BreakdownDonutProps) {
  const ref = useRef<View>(null);
  // What the mouse over the ring reported last. `activeId` alone may be older than the last event.
  const hovered = useRef<string | null>(undefined);
  const sliceAt = (point: Point | null) => point && donutSliceAt({ ...point, ...RING, slices });
  const mouse = useMouse(ref, (point) => {
    const id = sliceAt(point)?.id ?? null;
    if (id === hovered.current && id === activeId) return;
    hovered.current = id;
    onActiveChange(id);
  });
  return {
    ref,
    onPress: (event: GestureResponderEvent) => {
      const action = resolveDonutPress({
        hit: sliceAt(pressOffset(event, ref.current)),
        hoveringRing: hovered.current !== undefined && !isTouch(event),
        activeId,
      });
      if (action.kind === "open") onSelectItem?.(action.itemKey);
      else onActiveChange(action.kind === "highlight" ? action.id : null);
    },
    onPointerMove: (event: PointerEvent) => {
      if (event.nativeEvent.pointerType === "mouse") mouse.move(event);
    },
    onPointerLeave: (event: PointerEvent) => {
      if (event.nativeEvent.pointerType === "touch") return;
      hovered.current = undefined;
      mouse.leave();
      onActiveChange(null);
    },
  };
}

function DonutRing({
  slice,
  ...props
}: BreakdownDonutProps & { readonly slice: DonutSlice | undefined }) {
  const { theme, metric, geometry, noun, onSelectItem } = props;
  const { foreground, muted, background } = roles(theme);
  const pointer = useRingPointer(props);
  const ring = { ...RING, separatorColor: background };
  const drawing = (svg: string) => <SvgIconLeaf svg={svg} size={RING.size} color={foreground} />;
  const total = formatMetric(metric, geometry.total);
  // A long total is drawn smaller, so that it stays inside the ring.
  const totalStyle =
    total.length >= 12 ? "ringFigureLongest" : total.length >= 10 ? "ringFigureLong" : "ringFigure";
  const readout: readonly (readonly [text: string, style: TextStyle])[] = slice
    ? [
        [formatPercent(slice.share), figures(foreground, "ringFigure")],
        [formatMetric(metric, slice.value), figures(foreground, "labelStrong")],
        [slice.label, font(muted, "caption")],
      ]
    : [
        [total, figures(foreground, totalStyle)],
        [metric === "cost" ? "Total cost" : "Total tokens", font(muted, "caption")],
      ];
  return (
    <Pressable
      {...pointer}
      tabIndex={-1}
      accessibilityRole="image"
      accessibilityLabel={`${NOUN_LABELS[noun]} share donut chart totaling ${total}.`}
      style={[
        { width: RING.size, height: RING.size, alignSelf: "center" },
        !(slice?.kind === "item" && onSelectItem) && INSPECTABLE,
      ]}
    >
      <View pointerEvents="none" style={{ opacity: slice ? 0.35 : 1 }}>
        {drawing(donutSvg({ ...ring, slices: geometry.slices, activeId: null }))}
      </View>
      {slice ? (
        <View pointerEvents="none" style={COVER}>
          {drawing(donutActiveSliceSvg({ ...ring, slice }))}
        </View>
      ) : null}
      <View pointerEvents="none" style={[COVER, CENTERED_STATE]}>
        <View style={{ width: READOUT_WIDTH, alignItems: "center", gap: GAP.inline }}>
          {readout.map(([text, style], index) => (
            <Text key={index} numberOfLines={1} style={style}>
              {text}
            </Text>
          ))}
        </View>
      </View>
    </Pressable>
  );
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
}: Pick<
  BreakdownDonutProps,
  "theme" | "metric" | "compact" | "onActiveChange" | "onClearActive" | "onSelectItem"
> & {
  readonly slice: DonutSlice;
  readonly highlighted: boolean;
  readonly dimmed: boolean;
}) {
  const { foreground, muted, hover } = roles(theme);
  const { id, label } = slice;
  const share = formatPercent(slice.share);
  const amount = formatMetric(metric, slice.value);
  const opens = slice.kind === "item" && onSelectItem !== undefined;
  // A tap moves the focus here before it presses, which already highlights the row.
  const highlightedAtPressIn = useRef<boolean | null>(null);
  const activate = (wasHighlighted: boolean) => {
    if (slice.kind === "item") onSelectItem?.(slice.itemKey);
    else onActiveChange(wasHighlighted ? null : id);
  };
  const highlight = () => onActiveChange(id);
  const clear = () => (onClearActive ? onClearActive(id) : onActiveChange(null));
  return (
    <Pressable
      role="listitem"
      aria-label={`${label}, ${share}, ${amount}`}
      accessibilityHint={opens ? "Open details" : undefined}
      onPressIn={() => {
        highlightedAtPressIn.current = highlighted;
      }}
      onPress={() => {
        activate(highlightedAtPressIn.current ?? highlighted);
        highlightedAtPressIn.current = null;
      }}
      onKeyDown={(event) => {
        if (event.key !== " ") return;
        event.preventDefault();
        activate(highlighted);
      }}
      onHoverIn={highlight}
      onHoverOut={clear}
      onFocus={highlight}
      onBlur={clear}
      style={[
        row(GAP.related, {
          minHeight: space(compact ? 9 : 6.5),
          padding: space(1),
          borderRadius: RADIUS.md,
          backgroundColor: highlighted ? hover : "transparent",
          opacity: dimmed ? 0.52 : 1,
        }),
        !opens && INSPECTABLE,
      ]}
    >
      <Dot radius={RADIUS.xs} fill={slice.color} />
      <Text
        numberOfLines={1}
        style={font(highlighted ? foreground : muted, highlighted ? "labelStrong" : "label", {
          flex: 1,
        })}
      >
        {label}
      </Text>
      <Text style={figures(muted, "label", { flexShrink: 0 })}>{share}</Text>
      <Text
        style={figures(foreground, "labelStrong", {
          minWidth: 52,
          textAlign: "right",
          flexShrink: 0,
        })}
      >
        {amount}
      </Text>
    </Pressable>
  );
});

export const BreakdownDonut = memo(function BreakdownDonut(props: BreakdownDonutProps) {
  const { geometry, noun, activeId, ...shared } = props;
  const { slices, total } = geometry;
  const empty = slices.length === 0 || total <= 0;
  const [width, onLayout, ref] = useBreakdownWidth(empty ? "empty" : "donut");
  if (empty) return null;
  const beside = donutLegendBeside(width);
  return (
    <View ref={ref} onLayout={onLayout} style={beside ? row(space(5)) : { gap: GAP.group }}>
      <DonutRing {...props} slice={slices.find(({ id }) => id === activeId)} />
      <View
        role="list"
        aria-label={`${NOUN_LABELS[noun]} share breakdown`}
        style={{ gap: GAP.inline, ...(beside && { flex: 1 }) }}
      >
        {slices.map((slice) => (
          <LegendRow
            key={slice.id}
            {...shared}
            slice={slice}
            highlighted={slice.id === activeId}
            dimmed={activeId !== null && slice.id !== activeId}
          />
        ))}
      </View>
    </View>
  );
});
