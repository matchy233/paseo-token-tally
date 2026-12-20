function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function finiteNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

export function boundingRectOf(
  node: unknown,
): { readonly left: number; readonly top: number; readonly width: number; readonly height: number } | null {
  if (!isRecord(node) || typeof node["getBoundingClientRect"] !== "function") return null;
  const rect = node["getBoundingClientRect"]();
  if (!isRecord(rect)) return null;
  const left = finiteNumber(rect["left"]);
  const top = finiteNumber(rect["top"]);
  if (left === null || top === null) return null;
  const width = finiteNumber(rect["width"]) ?? 0;
  const height = finiteNumber(rect["height"]) ?? 0;
  return { left, top, width, height };
}

/** Resolves Pressable press coordinates on both native (`locationX/Y`) and web (`clientX/Y`). */
export function pressOffset(
  event: unknown,
  node: unknown,
): { readonly x: number; readonly y: number } | null {
  if (!isRecord(event) || !isRecord(event["nativeEvent"])) return null;
  const native = event["nativeEvent"];
  const locationX = finiteNumber(native["locationX"]);
  const locationY = finiteNumber(native["locationY"]);
  if (locationX !== null && locationY !== null) return { x: locationX, y: locationY };
  const clientX = finiteNumber(native["clientX"]);
  const clientY = finiteNumber(native["clientY"]);
  if (clientX === null || clientY === null) return null;
  const rect = boundingRectOf(node);
  return rect ? { x: clientX - rect.left, y: clientY - rect.top } : null;
}
