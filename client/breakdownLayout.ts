import { createContext, useContext } from "react";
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
