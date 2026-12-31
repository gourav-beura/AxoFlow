// The only code that clicks, selects an option or attaches a file (docs/adr/0064-fill-the-whole-form.md). Three things
// are clicked and no other: the input of a menu, an option of the list that the input names, and a radio button or
// checkbox or its own label. None that is, holds or is inside a button or a link. Enter is never pressed and nothing is
// forced, so a click lands on the thing itself or fails.

import type { ElementHandle, Locator, Page } from "playwright-core";
import { setTimeout as sleep } from "node:timers/promises";

export interface Waits {
  /** How long a menu may take to show its options. */
  menu: number;
  action: number;
}

/**
 * Whether a click on this element can only reach the element: it is no button or link, is in none, and holds none, with
 * the open shadow roots counted. It runs in the page, so it refers to nothing outside itself.
 */
function harmless(element: Element): boolean {
  const acting = "button, a, area, summary, input[type=submit], input[type=image], input[type=button], input[type=reset]";
  const inside = (start: Element): boolean => {
    let node: Element | null = start;
    while (node !== null) {
      if (node.matches(acting)) return true;
      if (node instanceof HTMLLabelElement && node.control?.matches(acting)) return true;
      const root = node.getRootNode();
      node = node.parentElement ?? (root instanceof ShadowRoot ? root.host : null);
    }
    return false;
  };
  const holds = (root: ParentNode): boolean =>
    root.querySelector(acting) !== null ||
    [...root.querySelectorAll("*")].some((node) => node.shadowRoot !== null && holds(node.shadowRoot));
  return !inside(element) && !holds(element) && (element.shadowRoot === null || !holds(element.shadowRoot));
}

async function click(target: ElementHandle<Element>, limit: number): Promise<boolean> {
  if (!(await target.evaluate(harmless))) return false;
  await target.click({ timeout: limit });
  return true;
}

/**
 * The options of the list the input names, as they are now; and whether that list is shown, is not busy and says in
 * words that there is no result. A box that is only open, or shows an empty or a loading list, has not said so.
 */
function listed(input: Element): { texts: string[]; multiple: boolean; none: boolean } {
  const names = (input.getAttribute("aria-controls") ?? input.getAttribute("aria-owns") ?? "").split(/\s+/);
  const lists = names.map((id) => document.getElementById(id)).filter((list) => list !== null);
  const options = lists.flatMap((list) => [...list.querySelectorAll("[role=option]")]);
  const says = /^(no (matching )?(options|results?|matches)( found)?|nothing found)\.?$/i;
  return {
    texts: options.slice(0, 301).map((option) => option.textContent.replace(/\s+/g, " ").trim().slice(0, 200)),
    multiple: lists.some(
      (list) =>
        list.getAttribute("aria-multiselectable") === "true" ||
        list.querySelector("[aria-multiselectable=true]") !== null,
    ),
    none:
      input.getAttribute("aria-busy") !== "true" &&
      lists.some(
        (list) =>
          list instanceof HTMLElement &&
          list.offsetParent !== null &&
          says.test(list.textContent.replace(/\s+/g, " ").trim()),
      ),
  };
}

/** The option at this place of the list, if it still has the text that was read there. */
function optionAt(input: Element, { index, text }: { index: number; text: string }): Element | null {
  const names = (input.getAttribute("aria-controls") ?? input.getAttribute("aria-owns") ?? "").split(/\s+/);
  const lists = names.map((id) => document.getElementById(id)).filter((list) => list !== null);
  const option = lists.flatMap((list) => [...list.querySelectorAll("[role=option]")])[index];
  return option?.textContent.replace(/\s+/g, " ").trim().slice(0, 200) === text ? option : null;
}

/** Waits until the list has options that stay the same for a moment, or none has come within the limit. */
async function options(box: Locator, waits: Waits, wanted?: (texts: string[]) => boolean) {
  const deadline = Date.now() + waits.menu;
  let last = "";
  for (;;) {
    const now = await box.evaluate(listed, undefined, { timeout: waits.action });
    const seen = JSON.stringify(now);
    const settled = seen === last && now.texts.length > 0 && (wanted === undefined || wanted(now.texts));
    if (settled || Date.now() >= deadline) return now;
    last = seen;
    await sleep(100);
  }
}

async function open(box: Locator, waits: Waits): Promise<boolean> {
  const input = await box.elementHandle({ timeout: waits.action });
  if (!(await input.evaluate((element) => element.matches("input[role=combobox]")))) return false;
  const shown = await input.evaluate((element) => element.getAttribute("aria-expanded") === "true");
  return shown || click(input, waits.action);
}

/** A menu closes when its input loses the focus. */
async function shut(box: Locator, waits: Waits): Promise<void> {
  await box.blur({ timeout: waits.action }).catch(() => undefined);
}

/** Opens a menu, reads its options and closes it. A menu that searches as you type shows none. */
export async function menuOptions(box: Locator, waits: Waits): Promise<{ texts: string[]; multiple: boolean }> {
  try {
    if (!(await open(box, waits))) return { texts: [], multiple: false };
    return await options(box, waits);
  } catch {
    return { texts: [], multiple: false };
  } finally {
    await shut(box, waits);
  }
}

/** `stale` is an option that was drawn again or moved after the list was read, so nothing was clicked. */
type Click = "clicked" | "refused" | "stale";

/** Clicks the option that was read at this place of the list that the input names. */
async function clickOption(box: Locator, index: number, text: string, waits: Waits): Promise<Click> {
  const handle = await box.evaluateHandle(optionAt, { index, text }, { timeout: waits.action });
  const option = handle.asElement();
  if (option === null) return "stale";
  try {
    return (await click(option, waits.action)) ? "clicked" : "refused";
  } catch (error) {
    // A click does not land on an element that has left the page.
    if (await option.evaluate((element) => element.isConnected)) throw error;
    return "stale";
  }
}

/** Reads a list and clicks in it, and does both again while the list changes under the click. */
async function again<T>(waits: Waits, attempt: () => Promise<T>, stale: (result: T) => boolean): Promise<T> {
  const deadline = Date.now() + waits.menu;
  let result = await attempt();
  while (stale(result) && Date.now() < deadline) result = await attempt();
  return result;
}

/** The place of the only option that passes, or -1. */
function only(texts: string[], passes: (text: string) => boolean): number {
  const found = texts.flatMap((text, index) => (passes(text) ? [index] : []));
  return found.length === 1 ? (found[0] ?? -1) : -1;
}

/**
 * Opens a menu and chooses each text, which exactly one option must have. First it clicks each `unwanted` option that
 * the worker chose before, which unticks it in a menu that takes several; an option that is not in the list is left.
 */
export async function chooseMenu(
  box: Locator,
  texts: readonly string[],
  waits: Waits,
  unwanted: readonly string[] = [],
): Promise<boolean> {
  /** Opens the menu and clicks the one option with this text. Without one, a text that is `optional` is left. */
  const pick = (text: string, optional: boolean): Promise<Click> =>
    again(
      waits,
      async () => {
        if (!(await open(box, waits))) return "refused";
        const shown = await options(box, waits, (all) => all.includes(text));
        const index = only(shown.texts, (option) => option === text);
        if (index < 0) return optional ? "clicked" : "refused";
        return clickOption(box, index, text, waits);
      },
      (result) => result === "stale",
    );
  try {
    for (const text of unwanted) {
      if ((await pick(text, true)) !== "clicked") return false;
      await shut(box, waits);
    }
    for (const text of texts) {
      if ((await pick(text, false)) !== "clicked") return false;
    }
    return true;
  } finally {
    await shut(box, waits);
  }
}

const words = (text: string) => text.trim().replace(/\s+/g, " ").toLowerCase();

/** The comma-separated parts of an option, each in lower case with its spaces collapsed. */
function placeParts(option: string): string[] {
  return option.split(",").map(words);
}

/** Whether the first part is the city itself, not a `City of` form. */
export function isExactPlace(option: string, matches: readonly (readonly string[])[]): boolean {
  const [first] = matches;
  if (first === undefined) return false;
  const head = placeParts(option)[0] ?? "";
  return first.map(words).includes(head) && isPlace(option, matches);
}

/**
 * Whether an option is the place: its first part is the first name, or `City of` and that name, and each group has one
 * of its parts. Near names such as `North Chicago` do not pass. Prefixes other than `City of ` do not pass.
 */
export function isPlace(option: string, matches: readonly (readonly string[])[]): boolean {
  const parts = placeParts(option);
  const names = (group: readonly string[]) => group.map(words);
  const [first] = matches;
  if (first === undefined) return false;
  const head = parts[0] ?? "";
  const cities = names(first);
  const named = cities.includes(head) || cities.some((city) => head === `city of ${city}`);
  if (!named) return false;
  // The first group is already the city (or `City of` that city). Later groups still need a matching part.
  return matches.slice(1).every((group) => names(group).some((name) => parts.includes(name)));
}

/** Whether an option is the name: letter case and repeated spaces aside, the whole text is the same. */
export function isName(option: string, name: string): boolean {
  return words(option) === words(name);
}

/** What a search came to: the text chosen, or why none was. `no_result` is a search with no result within the wait. */
export type Outcome = { chosen: string } | { failed: "no_match" | "several" | "no_result" | "not_clicked" };

/**
 * Types the query into a search box and chooses the only result that passes. Without one, the box is left empty and
 * the outcome says why: no result passed, more than one did, no result came within the wait, or the one result could
 * not be clicked. An empty list is no match only when it says that there is no result; a box that has said nothing by
 * the wait's end had no result in time.
 */
/** Types a query and reads the options the page shows. Nothing is clicked, and the query stays in the box. */
export async function listSearch(
  box: Locator,
  type: () => Promise<void>,
  waits: Waits,
): Promise<{ texts: string[]; none: boolean }> {
  try {
    const input = await box.elementHandle({ timeout: waits.action });
    if (await input.evaluate((element) => element.matches("[role=combobox]"))) await open(box, waits);
    await type();
    const shown = await options(box, waits);
    return { texts: shown.texts, none: shown.none };
  } catch {
    return { texts: [], none: false };
  }
}

/**
 * Types the query if the box does not already hold it, then clicks the one option whose whole text is `text`.
 * The list is read again if it moved. Nothing is forced and Enter is not pressed.
 */
export async function pickShown(
  box: Locator,
  text: string,
  type: () => Promise<void>,
  waits: Waits,
): Promise<Outcome> {
  let chosen: string | null = null;
  try {
    const input = await box.elementHandle({ timeout: waits.action });
    if (await input.evaluate((element) => element.matches("[role=combobox]"))) await open(box, waits);
    const held = await box.inputValue();
    if (held === "") await type();
    const outcome = await again<Outcome | "stale">(
      waits,
      async () => {
        const shown = await options(box, waits, (all) => all.includes(text));
        const found = shown.texts.flatMap((option, index) => (option === text ? [index] : []));
        if (found.length > 1) return { failed: "several" };
        const [index] = found;
        const option = index === undefined ? undefined : shown.texts[index];
        if (index === undefined || option === undefined) {
          return { failed: shown.texts.length === 0 && !shown.none ? "no_result" : "no_match" };
        }
        const result = await clickOption(box, index, option, waits);
        if (result === "clicked") return { chosen: option };
        return result === "refused" ? { failed: "not_clicked" } : "stale";
      },
      (result) => result === "stale",
    );
    if (outcome === "stale") return { failed: "not_clicked" };
    if ("chosen" in outcome) chosen = outcome.chosen;
    return outcome;
  } finally {
    if (chosen === null) await box.fill("", { timeout: waits.action }).catch(() => undefined);
    await shut(box, waits);
  }
}

export async function search(
  box: Locator,
  passes: (text: string) => boolean,
  type: () => Promise<void>,
  waits: Waits,
  prefer?: (text: string) => boolean,
): Promise<Outcome> {
  let chosen: string | null = null;
  try {
    const input = await box.elementHandle({ timeout: waits.action });
    if (await input.evaluate((element) => element.matches("[role=combobox]"))) await open(box, waits);
    await type();
    const outcome = await again<Outcome | "stale">(
      waits,
      async () => {
        const shown = await options(box, waits, (all) => {
          if (!all.some(passes)) return false;
          // Keep waiting while only a `City of` form has passed: the exact city may still arrive in this wait.
          if (prefer !== undefined && !all.some(prefer)) return false;
          return true;
        });
        let found = shown.texts.flatMap((text, index) => (passes(text) ? [index] : []));
        if (found.length > 1 && prefer !== undefined) {
          const better = found.filter((index) => prefer(shown.texts[index] ?? ""));
          if (better.length === 1) found = better;
        }
        if (found.length > 1) return { failed: "several" };
        const [index] = found;
        const text = index === undefined ? undefined : shown.texts[index];
        if (index === undefined || text === undefined) {
          return { failed: shown.texts.length === 0 && !shown.none ? "no_result" : "no_match" };
        }
        const result = await clickOption(box, index, text, waits);
        if (result === "clicked") return { chosen: text };
        return result === "refused" ? { failed: "not_clicked" } : "stale";
      },
      (result) => result === "stale",
    );
    if (outcome === "stale") return { failed: "not_clicked" };
    if ("chosen" in outcome) chosen = outcome.chosen;
    return outcome;
  } finally {
    if (chosen === null) await box.fill("", { timeout: waits.action }).catch(() => undefined);
    await shut(box, waits);
  }
}

export async function chooseSelect(box: Locator, texts: readonly string[], waits: Waits): Promise<boolean> {
  await box.selectOption(
    texts.map((label) => ({ label })),
    { timeout: waits.action },
  );
  return true;
}

/** The radio buttons or checkboxes of one group, by the label each has. */
function inGroup(first: Element, text: string): Element | null {
  const input = first as HTMLInputElement;
  const words = (value: string | null | undefined) => (value ?? "").replace(/\s+/g, " ").trim().slice(0, 200);
  const group =
    input.name === ""
      ? [input]
      : [...document.querySelectorAll<HTMLInputElement>("input")].filter(
          (other) => other.type === input.type && other.name === input.name,
        );
  const found = group.filter((box) => words(box.labels?.[0]?.textContent ?? box.value) === text);
  return found.length === 1 ? (found[0] ?? null) : null;
}

/** Clicks a radio button or checkbox, or its own label when the button is not shown. */
async function clickBox(page: Page, box: ElementHandle<HTMLInputElement>, waits: Waits): Promise<boolean> {
  if (await box.isVisible()) return click(box, waits.action);
  const label = (await page.evaluateHandle((input) => input.labels?.[0] ?? null, box)).asElement();
  return label !== null && click(label, waits.action);
}

/**
 * Clicks each wanted radio button or checkbox that is not checked, and unticks the ones the worker ticked before that
 * are no longer wanted (`unwanted`). Only those boxes are touched.
 */
export async function chooseGroup(
  page: Page,
  first: Locator,
  texts: readonly string[],
  waits: Waits,
  unwanted: readonly string[] = [],
): Promise<boolean> {
  for (const text of texts) {
    const handle = await first.evaluateHandle(inGroup, text, { timeout: waits.action });
    const box = handle.asElement() as ElementHandle<HTMLInputElement> | null;
    if (box === null) return false;
    if (await box.isChecked()) continue;
    if (!(await clickBox(page, box, waits))) return false;
  }
  for (const text of unwanted) {
    const handle = await first.evaluateHandle(inGroup, text, { timeout: waits.action });
    const box = handle.asElement() as ElementHandle<HTMLInputElement> | null;
    if (box === null || !(await box.isChecked())) continue;
    if (!(await clickBox(page, box, waits))) return false;
  }
  return true;
}

/** Puts the file into the file box, with no click and no file chooser. */
export async function attach(box: Locator, name: string, buffer: Buffer, waits: Waits): Promise<void> {
  await box.setInputFiles({ name, mimeType: "application/pdf", buffer }, { timeout: waits.action });
}
