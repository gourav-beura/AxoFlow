// Unsent missing-answer drafts. They live as long as the tab, never in browser storage, and a reload loses them.
import type { Draft } from "./missingFill.ts";

const held = new Map<string, { readonly [key: string]: Draft }>();

const idOf = (jobId: string, sessionId: string): string => `${jobId}:${sessionId}`;

export function draftsOf(jobId: string, sessionId: string): { readonly [key: string]: Draft } {
  return held.get(idOf(jobId, sessionId)) ?? {};
}

export function keepDrafts(jobId: string, sessionId: string, drafts: { readonly [key: string]: Draft }): void {
  held.set(idOf(jobId, sessionId), drafts);
}

export function dropDrafts(jobId: string, sessionId: string): void {
  held.delete(idOf(jobId, sessionId));
}

export function forgetDrafts(): void {
  held.clear();
}

export function keepRemaining(
  jobId: string,
  sessionId: string,
  keys: readonly string[],
): { readonly [key: string]: Draft } {
  const now = draftsOf(jobId, sessionId);
  const kept: { [key: string]: Draft } = {};
  for (const key of keys) {
    const draft = now[key];
    if (draft !== undefined) kept[key] = draft;
  }
  keepDrafts(jobId, sessionId, kept);
  return kept;
}
