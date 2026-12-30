import { createContext, useCallback, useContext, useState } from "react";
import { tableColumns, tableMode } from "./responsive.js";
import { useMeasuredWidth } from "./ui.js";

// A parent can switch columns after child layout effects have already measured the first row.
export const BreakdownLayout = createContext("standalone");

export function useBreakdownWidth(part: string) {
  const layout = useContext(BreakdownLayout);
  return useMeasuredWidth(`breakdown:${layout}:${part}`);
}

export function useTableColumns(compact: boolean) {
  const [width, onLayout, ref] = useBreakdownWidth("table");
  return [tableColumns(tableMode(width, compact)), { ref, onLayout }] as const;
}

export function useBreakdownHeights() {
  const [heights, setHeights] = useState<Readonly<Record<string, number>>>({});
  const record = useCallback((key: string, height: number) => {
    setHeights((current) =>
      height > (current[key] ?? 0) ? { ...current, [key]: height } : current,
    );
  }, []);
  return [heights, record] as const;
}
