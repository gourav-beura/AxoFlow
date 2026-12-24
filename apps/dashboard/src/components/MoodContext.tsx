import { createContext, useContext, useId, useLayoutEffect } from "react";

// What the mascot is doing. Pages report what is really happening, and the shell shows the first that applies.
export type Mood = "idle" | "listen" | "work" | "recall" | "talk";

const ORDER = ["listen", "work", "recall", "talk"] as const;

export function moodOf(reported: Iterable<Mood>): Mood {
  const active = new Set(reported);
  return ORDER.find((mood) => active.has(mood)) ?? "idle";
}

export const MoodContext = createContext<(source: string, mood: Mood | undefined) => void>(() => undefined);

// Reports a mood for as long as the caller passes it. Leaving the page takes it back.
export function useMood(mood: Mood | undefined): void {
  const report = useContext(MoodContext);
  const source = useId();
  useLayoutEffect(() => {
    if (mood === undefined) return undefined;
    report(source, mood);
    return () => { report(source, undefined); };
  }, [mood, source, report]);
}
