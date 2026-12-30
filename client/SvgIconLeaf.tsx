import { Icon } from "@getpaseo/plugin/client/ui";
import { memo, useMemo } from "react";
import { Platform, View, type ViewStyle } from "react-native";
import { hatchCanvasSide, hatchTemplateSvg } from "./limitBar.js";
import { COVER } from "./style.js";

/**
 * Isolates Paseo host `<Icon icon={{ svg }} />` behind a `React.memo` boundary with primitive
 * props and a memoized descriptor object so hover/tooltip/sibling updates never re-invoke host
 * SVG validation (`findSvgIconProblem`) or re-render `SvgXml`.
 */
export const SvgIconLeaf = memo(function SvgIconLeaf({
  svg,
  size,
  color,
}: {
  readonly svg: string;
  readonly size: number;
  readonly color: string;
}) {
  const icon = useMemo(() => ({ svg }), [svg]);
  return <Icon icon={icon} size={size} color={color} />;
});

/**
 * Diagonal 45° refill/estimate hatch matching T3's 7px tile.
 *
 * On Web, uses GPU-composited CSS `repeating-linear-gradient` (zero `<svg>` nodes, zero
 * `ResizeObserver` measurements, zero host SVG map allocations). On Native (iOS/Android),
 * renders a bounded `currentColor` SVG template through `SvgIconLeaf`.
 */
export const HatchFill = memo(function HatchFill({
  color,
  width,
  height,
  opacity = 1,
}: {
  readonly color: string;
  readonly width: number;
  readonly height: number;
  readonly opacity?: number;
}) {
  if (Platform.OS === "web") {
    const style = {
      ...COVER,
      opacity,
      // 135deg with 4.95px perpendicular period = 4.95 * sqrt(2) ≈ 7.00px horizontal stripe period.
      backgroundImage: `repeating-linear-gradient(135deg, transparent 0px, transparent 1px, ${color} 1px, ${color} 2px, transparent 2px, transparent 4.95px)`,
    } as ViewStyle;
    return <View pointerEvents="none" style={style} />;
  }

  const side = hatchCanvasSide(width, height);
  return (
    <View
      pointerEvents="none"
      style={{ position: "absolute", left: 0, top: 0, width: side, height: side, opacity }}
    >
      <SvgIconLeaf svg={hatchTemplateSvg(side, height)} size={side} color={color} />
    </View>
  );
});
