// The fills the worker holds. Up to five have a browser; a finished one stays readable until newer ones push it out.

import { randomBytes } from "node:crypto";

import { Fill } from "./fill.ts";
import type { Setup } from "./fill.ts";

/** How many fills may hold a browser at once. The backend has the same number. */
export const MAX_OPEN = 5;
const KEPT = 100;

export class Fills {
  private readonly fills = new Map<string, Fill>();
  private readonly setup: Setup;

  constructor(setup: Setup) {
    this.setup = setup;
  }

  /** The fills that hold a browser. */
  open(): string[] {
    return [...this.fills.values()].filter((fill) => fill.open).map((fill) => fill.id);
  }

  get(id: string): Fill | undefined {
    return this.fills.get(id);
  }

  /** A new fill, or null when five are open. */
  start(url: string): Fill | null {
    if (this.open().length >= MAX_OPEN) return null;
    const fill = new Fill(randomBytes(16).toString("hex"), url, this.setup);
    this.fills.set(fill.id, fill);
    for (const [id, old] of this.fills) {
      if (this.fills.size <= KEPT) break;
      if (!old.open) this.fills.delete(id);
    }
    void fill.start();
    return fill;
  }

  async stopAll(): Promise<void> {
    await Promise.all([...this.fills.values()].map((fill) => fill.end("stopped")));
  }
}
