import type { GestureResponderEvent } from "react-native";
import type { Point } from "./chart.js";

/** Null for a view that cannot tell at once, as on native. */
export const boundingRectOf = (view: unknown): DOMRect | null =>
  (view as Partial<Element> | null)?.getBoundingClientRect?.() ?? null;

/** Where in `view` a press was; native tells itself, and a key press has no place. */
export function pressOffset(event: GestureResponderEvent, view: unknown): Point | null {
  // A key press on a focused Pressable of react-native-web comes without `nativeEvent`.
  const native: Partial<Record<"locationX" | "locationY" | "clientX" | "clientY", number>> =
    event.nativeEvent ?? {};
  const { locationX, locationY, clientX, clientY } = native;
  if (locationX !== undefined && locationY !== undefined) return { x: locationX, y: locationY };
  const rect = boundingRectOf(view);
  if (!rect || clientX === undefined || clientY === undefined) return null;
  return { x: clientX - rect.left, y: clientY - rect.top };
}
