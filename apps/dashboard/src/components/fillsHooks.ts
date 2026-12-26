import { useSyncExternalStore } from "react";
import { fillRows, subscribeFills, type FillRow } from "./fills.ts";

export function useFillRows(): readonly FillRow[] | undefined {
  return useSyncExternalStore(subscribeFills, fillRows, fillRows);
}
