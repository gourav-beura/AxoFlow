import { useSyncExternalStore } from "react";
import { fillRows, subscribeFills, type Watched } from "./fills.ts";

// The rows are as the loader given to the watcher answers them.
export function useFillRows(): readonly Watched[] | undefined {
  return useSyncExternalStore(subscribeFills, fillRows, fillRows);
}
