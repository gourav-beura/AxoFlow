// What runs inside the employer's page. Each function is sent to the browser as source, so it uses nothing from this
// module. The page is untrusted: these only read, and none clicks or presses a key.

import type { Control, Kind } from "./types.ts";

/**
 * Runs before any of the page's scripts, in every frame: WebRTC is removed everywhere, and outside CAPTCHA frames a
 * form cannot be submitted. A take-over lifts that and sets it again on a window property named `toggle`, a word that
 * the page cannot guess. The network checks stand whether or not this does (docs/adr/0065-take-over.md).
 */
export function guard({ captcha, toggle }: { captcha: readonly string[]; toggle: string }): void {
  const gone = [
    "RTCPeerConnection",
    "webkitRTCPeerConnection",
    "RTCDataChannel",
    "SharedWorker",
    "WebTransport",
  ];
  for (const name of gone) {
    Object.defineProperty(window, name, { value: undefined, writable: false, configurable: false });
  }
  const host = location.hostname;
  if (captcha.some((name) => (name.startsWith("*.") ? host.endsWith(name.slice(1)) : host === name))) return;
  let lifted = false;
  Object.defineProperty(window, toggle, {
    configurable: false,
    enumerable: false,
    get() {
      return lifted;
    },
    set(value: boolean) {
      lifted = value;
    },
  });
  window.addEventListener(
    "submit",
    (event) => {
      if (lifted) return;
      event.preventDefault();
      event.stopImmediatePropagation();
    },
    true,
  );
  // A worker has globals that this script does not reach, WebTransport among them, so the page gets a worker that runs
  // nothing. A CAPTCHA frame keeps the real one.
  class Idle extends EventTarget {
    postMessage(): void {}
    terminate(): void {}
  }
  Object.defineProperty(window, "Worker", { value: Idle, writable: false, configurable: false });
  // Saved before the guard replaces them. Calling through the prototype later would recurse into the guard.
  // eslint-disable-next-line @typescript-eslint/unbound-method -- the native submit is saved before the guard replaces it
  const nativeSubmit = HTMLFormElement.prototype.submit;
  // eslint-disable-next-line @typescript-eslint/unbound-method -- the native requestSubmit is saved before the guard replaces it
  const nativeRequestSubmit = HTMLFormElement.prototype.requestSubmit;
  Object.defineProperty(HTMLFormElement.prototype, "submit", {
    value(this: HTMLFormElement): void {
      if (lifted) nativeSubmit.call(this);
    },
    writable: false,
    configurable: false,
  });
  Object.defineProperty(HTMLFormElement.prototype, "requestSubmit", {
    value(this: HTMLFormElement, submitter?: HTMLElement): void {
      if (lifted) nativeRequestSubmit.call(this, submitter);
    },
    writable: false,
    configurable: false,
  });
  Object.defineProperty(window, "open", { value: () => null, writable: false, configurable: false });
  // With three arguments, `document.open` opens a window too. A window that got past this is held by the browser's check,
  // and its opener waits with it.
  const rewrite = Object.getOwnPropertyDescriptor(Document.prototype, "open")?.value as (...args: unknown[]) => unknown;
  Object.defineProperty(Document.prototype, "open", {
    value(this: Document, ...args: unknown[]): unknown {
      return args.length >= 3 ? null : Reflect.apply(rewrite, this, args);
    },
    writable: false,
    configurable: false,
  });
  Object.defineProperty(Navigator.prototype, "sendBeacon", { value: () => false, writable: false, configurable: false });
}

/** Tells the guard of one frame whether the lift holds. The only write the worker itself makes on the page. */
export function setGuard({ name, detail }: { name: string; detail: boolean }): void {
  (window as unknown as Record<string, boolean>)[name] = detail;
}

export interface ReadField {
  key: string;
  domId: string | null;
  label: string;
  kind: Kind;
  required: boolean;
  control: Control;
  options: string[];
  maxLength: number | null;
  multiple: boolean;
  acceptsPdf: boolean;
}

export interface ReadForm {
  fields: ReadField[];
  /** Whether the page has something only an application form has. */
  isForm: boolean;
}

/** Lists the form's controls in page order and marks each with a key. It never reads what a box holds. */
export function readForm(): ReadForm {
  const shown = (element: Element): boolean => {
    const box = element.getBoundingClientRect();
    if (box.width < 2 || box.height < 2 || box.right + window.scrollX <= 0) return false;
    for (let node: Element | null = element; node !== null; node = node.parentElement) {
      const style = getComputedStyle(node);
      if (style.display === "none" || style.visibility === "hidden" || Number(style.opacity) === 0) return false;
    }
    return true;
  };
  const words = (text: string | null | undefined) => (text ?? "").replace(/\s+/g, " ").trim();
  const labelOf = (control: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement): string => {
    const group = control.type === "radio" || control.type === "checkbox";
    const legend = group ? control.closest("fieldset")?.querySelector("legend")?.textContent : null;
    const by = control.getAttribute("aria-labelledby");
    const named = by === null ? "" : by.split(/\s+/).map((id) => document.getElementById(id)?.textContent ?? "").join(" ");
    const candidates = [
      legend,
      control.labels?.[0]?.textContent,
      named,
      control.getAttribute("aria-label"),
      control.getAttribute("placeholder"),
      control.name,
      control.id,
    ];
    return words(candidates.find((text) => words(text) !== "")).slice(0, 1000);
  };
  const kindOf = (control: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement): Kind => {
    if (control instanceof HTMLSelectElement) return "choice";
    if (control.type === "file") return "file";
    if (control.type === "radio" || control.type === "checkbox") return "choice";
    if (control.getAttribute("role") === "combobox" || control.hasAttribute("aria-autocomplete")) return "choice";
    if (control.disabled || control.readOnly) return "other";
    if (control instanceof HTMLTextAreaElement) return "long_text";
    const type = control.type;
    return type === "text" || type === "email" || type === "tel" || type === "url" ? type : "other";
  };

  const controlOf = (control: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement): Control => {
    if (control instanceof HTMLSelectElement) return "select";
    if (control instanceof HTMLTextAreaElement) return "textarea";
    if (control.type === "file" || control.type === "radio" || control.type === "checkbox") return control.type;
    if (control.getAttribute("role") === "combobox" || control.hasAttribute("aria-autocomplete")) return "combobox";
    return "input";
  };
  const inGroup = (control: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement): HTMLInputElement[] =>
    control.name === ""
      ? [control as HTMLInputElement]
      : [...document.querySelectorAll<HTMLInputElement>("input")].filter(
          (other) => other.type === control.type && other.name === control.name,
        );
  const optionsOf = (control: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement): string[] => {
    let texts: string[] = [];
    if (control instanceof HTMLSelectElement) {
      texts = [...control.options].filter((option) => option.value !== "" && !option.disabled).map((o) => words(o.textContent));
    } else if (control.type === "radio" || control.type === "checkbox") {
      texts = inGroup(control).map((input) => words(input.labels?.[0]?.textContent ?? input.value));
    }
    // One past the most that is read says that there are more.
    return texts.slice(0, 301).map((text) => text.slice(0, 200));
  };
  const takesPdf = (accept: string): boolean =>
    accept.trim() === "" ||
    accept.split(",").some((type) => [".pdf", "application/pdf", "application/*", "*/*"].includes(type.trim().toLowerCase()));

  const limit = 200;
  const fields: ReadField[] = [];
  const groups = new Set<string>();
  let isForm = false;
  let next = Number(document.documentElement.dataset["axoKeys"] ?? "0");
  const skipped = new Set(["hidden", "submit", "button", "reset", "image"]);
  for (const control of document.querySelectorAll<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>(
    "input, textarea, select",
  )) {
    if (skipped.has(control.type) || control.getAttribute("aria-hidden") === "true") continue;
    const group = control.type === "radio" || control.type === "checkbox";
    const label = control.labels?.[0];
    // A file box is usually hidden behind a button, and a radio button behind its label.
    const visible =
      control.type === "file" || shown(control) || (group && label !== undefined && shown(label));
    if (!visible) continue;
    if (group && control.name !== "") {
      if (groups.has(control.name)) continue;
      groups.add(control.name);
    }
    if (["first_name", "last_name", "email"].includes(control.id) || control.type === "email" || control.type === "file") {
      isForm = true;
    }
    let key = control.dataset["axoKey"];
    if (key === undefined) {
      next += 1;
      key = `f${String(next)}`;
      control.dataset["axoKey"] = key;
    }
    if (fields.length === limit) {
      fields.push({
        key,
        domId: null,
        label: "There are more fields than AxoFlow lists. Check the rest of the form yourself.",
        kind: "other",
        required: false,
        control: "input",
        options: [],
        maxLength: null,
        multiple: false,
        acceptsPdf: false,
      });
      break;
    }
    const text = labelOf(control);
    fields.push({
      key,
      domId: control.id === "" ? null : control.id,
      label: text,
      kind: kindOf(control),
      required: control.required || control.getAttribute("aria-required") === "true" || text.endsWith("*"),
      control: controlOf(control),
      options: optionsOf(control),
      maxLength: "maxLength" in control && control.maxLength > 0 ? control.maxLength : null,
      multiple:
        (control instanceof HTMLSelectElement && control.multiple) ||
        (control.type === "checkbox" && inGroup(control).length > 1),
      acceptsPdf: control.type === "file" ? takesPdf(control.getAttribute("accept") ?? "") : false,
    });
  }
  document.documentElement.dataset["axoKeys"] = String(next);
  return { fields, isForm };
}

/**
 * Whether a frame's element can be seen: at least this size, at least half inside the page, and not hidden or
 * transparent through itself or a parent. It runs in the page that holds the frame, never in the frame.
 */
export function frameShows(element: Element, size: { width: number; height: number }): boolean {
  const box = element.getBoundingClientRect();
  if (box.width < size.width || box.height < size.height) return false;
  let opacity = 1;
  for (let node: Element | null = element; node !== null; ) {
    const style = getComputedStyle(node);
    if (style.display === "none" || style.visibility === "hidden") return false;
    opacity *= Number(style.opacity);
    const root = node.getRootNode();
    node = node.parentElement ?? (root instanceof ShadowRoot ? root.host : null);
  }
  if (opacity < 0.1) return false;
  const page = document.documentElement;
  const left = box.left + window.scrollX;
  const top = box.top + window.scrollY;
  const width = Math.min(left + box.width, Math.max(page.scrollWidth, window.innerWidth)) - Math.max(left, 0);
  const height = Math.min(top + box.height, Math.max(page.scrollHeight, window.innerHeight)) - Math.max(top, 0);
  return Math.max(width, 0) * Math.max(height, 0) >= (box.width * box.height) / 2;
}

/** Whether a frame's element lies over the whole window. */
export function frameCovers(element: Element): boolean {
  const box = element.getBoundingClientRect();
  return box.width >= window.innerWidth * 0.9 && box.height >= window.innerHeight * 0.9;
}

/** Whether a frame's page shows nothing: no words, no control, no picture and no colour. It only reads. */
export function frameEmpty(): boolean {
  const clear = (colour: string) => colour === "transparent" || /^rgba\(.*,\s*0\)$/.test(colour);
  const own = new Set(["img", "svg", "canvas", "video", "iframe", "input", "button", "textarea", "select"]);
  return [document.documentElement, ...document.querySelectorAll("body, body *")].every((element) => {
    const style = getComputedStyle(element);
    const box = element.getBoundingClientRect();
    if (style.display === "none" || style.visibility === "hidden" || Number(style.opacity) === 0) return true;
    if (!clear(style.backgroundColor) || style.backgroundImage !== "none") return false;
    if (box.width < 2 || box.height < 2) return true;
    if (own.has(element.localName) || style.boxShadow !== "none" || parseFloat(style.borderTopWidth) > 0) return false;
    return ![...element.childNodes].some((node) => node.nodeType === Node.TEXT_NODE && (node.textContent ?? "").trim() !== "");
  });
}

/** Whether a CAPTCHA's response field holds something. Only that is read, never the value. */
export function solved(): boolean {
  const names = ["g-recaptcha-response", "h-captcha-response", "cf-turnstile-response"];
  return names.some((name) =>
    [...document.getElementsByName(name)].some((field) => (field as HTMLTextAreaElement).value !== ""),
  );
}

/** The addresses of the frames in the page that can be seen, for recognising a check that was not loaded. */
export function shownFrames(): string[] {
  return [...document.querySelectorAll("iframe")]
    .filter((frame) => {
      const box = frame.getBoundingClientRect();
      const style = getComputedStyle(frame);
      return box.width >= 150 && box.height >= 50 && style.display !== "none" && style.visibility !== "hidden";
    })
    .map((frame) => frame.src);
}

/**
 * What a field shows as chosen: the selected options, the checked boxes' labels, or what stands beside a menu's input.
 * For a menu, the options and the wanted texts are the texts that would count as chosen. For a select, only the wanted
 * texts count among the first option. It only reads.
 */
export function chosenIn(control: Element, texts: { options: readonly string[]; wanted: readonly string[] }): string[] {
  const { wanted } = texts;
  const known = [...texts.options, ...wanted];
  const words = (text: string | null | undefined) => (text ?? "").replace(/\s+/g, " ").trim();
  if (control instanceof HTMLSelectElement) {
    // The browser selects the first option of a select that has no selected one, and that is not a choice. The first
    // option counts when it is one of the texts the worker chose.
    return [...control.selectedOptions]
      .filter(
        (option) =>
          option.value !== "" &&
          (option.defaultSelected || option.index > 0 || wanted.includes(words(option.textContent))),
      )
      .map((option) => words(option.textContent));
  }
  const input = control as HTMLInputElement;
  if (input.type === "radio" || input.type === "checkbox") {
    const group =
      input.name === ""
        ? [input]
        : [...document.querySelectorAll<HTMLInputElement>("input")].filter(
            (other) => other.type === input.type && other.name === input.name,
          );
    return group.filter((box) => box.checked).map((box) => words(box.labels?.[0]?.textContent ?? box.value));
  }
  const found = new Set<string>();
  if (input.value !== "") found.add(words(input.value));
  // The nearest boxes around the input that hold no other field and no label.
  for (let node = input.parentElement; node !== null; node = node.parentElement) {
    if (node.querySelector("label, legend") !== null) break;
    if ([...node.querySelectorAll("input:not([type=hidden]), textarea, select")].some((other) => other !== input)) break;
    for (const leaf of node.querySelectorAll("*")) {
      const text = words(leaf.textContent);
      if (leaf.children.length === 0 && known.includes(text) && leaf.closest("[role=listbox]") === null) found.add(text);
    }
  }
  return [...found];
}
