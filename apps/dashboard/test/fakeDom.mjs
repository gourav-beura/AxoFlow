// A small DOM stand-in for the React tests. The repo has no DOM library and no new dependency is allowed, so this runs
// react-dom's client against the parts of the DOM the dashboard uses: elements, text, attributes, focus with focusin and
// focusout, click and other events bubbling to the root, removal of a focused element, visibilitychange and a
// selector for tags, classes and attributes. A focused element that is removed leaves focus on the body, as a browser
// does, and no event fires for it.

class FakeNode {
  contains(node) {
    return containsNode(this, node);
  }

  constructor(ownerDocument) {
    this.ownerDocument = ownerDocument;
    this.childNodes = [];
    this.parentNode = null;
    this.listeners = [];
  }

  get isConnected() {
    for (let node = this; node !== null; node = node.parentNode) {
      if (node === this.ownerDocument) return true;
    }
    return false;
  }

  get firstChild() {
    return this.childNodes[0] ?? null;
  }

  get lastChild() {
    return this.childNodes.at(-1) ?? null;
  }

  get nextSibling() {
    if (this.parentNode === null) return null;
    const siblings = this.parentNode.childNodes;
    return siblings[siblings.indexOf(this) + 1] ?? null;
  }

  appendChild(child) {
    return this.insertBefore(child, null);
  }

  insertBefore(child, before) {
    if (child.parentNode !== null) child.parentNode.removeChild(child);
    const at = before === null ? -1 : this.childNodes.indexOf(before);
    if (at < 0) this.childNodes.push(child);
    else this.childNodes.splice(at, 0, child);
    child.parentNode = this;
    return child;
  }

  removeChild(child) {
    const at = this.childNodes.indexOf(child);
    if (at < 0) throw new Error("the node to remove is not a child of this node");
    this.childNodes.splice(at, 1);
    child.parentNode = null;
    const doc = this.ownerDocument;
    if (doc !== undefined && doc.activeElement !== null && containsNode(child, doc.activeElement)) {
      // A browser moves focus to the body when the focused element leaves the page, and fires no event for it.
      doc.activeElement = doc.body;
    }
    return child;
  }

  addEventListener(type, listener, options) {
    const capture = options === true || (typeof options === "object" && options?.capture === true);
    this.listeners.push({ type, listener, capture });
  }

  removeEventListener(type, listener, options) {
    const capture = options === true || (typeof options === "object" && options?.capture === true);
    this.listeners = this.listeners.filter(
      (entry) => !(entry.type === type && entry.listener === listener && entry.capture === capture),
    );
  }

  // Calls the listeners of one node for one event, in capture or bubble order.
  fire(event, phase) {
    event.currentTarget = this;
    for (const entry of [...this.listeners]) {
      if (entry.type !== event.type) continue;
      if (phase === "capture" ? !entry.capture : entry.capture) continue;
      entry.listener(event);
    }
  }

  // Runs the event the way a browser does: capture from the top down, then the target, then bubble up when it bubbles.
  dispatchEvent(event) {
    const path = [];
    for (let node = this.parentNode; node !== null; node = node.parentNode) path.unshift(node);
    const stop = () => event.propagationStopped;
    event.target ??= this;
    event.eventPhase = 1;
    for (const node of path) {
      if (stop()) break;
      node.fire(event, "capture");
    }
    if (!stop()) {
      event.eventPhase = 2;
      this.fire(event, "capture");
      this.fire(event, "bubble");
    }
    if (event.bubbles && !stop()) {
      event.eventPhase = 3;
      for (const node of [...path].reverse()) {
        if (stop()) break;
        node.fire(event, "bubble");
      }
    }
    event.currentTarget = null;
    return !event.defaultPrevented;
  }
}

function containsNode(root, node) {
  for (let current = node; current !== null; current = current.parentNode) {
    if (current === root) return true;
  }
  return false;
}

function makeEvent(type, target, init = {}) {
  return {
    type,
    target,
    currentTarget: null,
    bubbles: init.bubbles ?? true,
    relatedTarget: init.relatedTarget ?? null,
    defaultPrevented: false,
    propagationStopped: false,
    button: 0,
    preventDefault() {
      this.defaultPrevented = true;
    },
    stopPropagation() {
      this.propagationStopped = true;
    },
  };
}

// The selector subset the dashboard and its tests use: a tag, .class, [attr], [attr="v"] and [attr^="v"], in one
// compound selector, and a comma list of them.
function parseCompound(selector) {
  const parts = { tag: undefined, classes: [], attrs: [] };
  const pattern = /([a-zA-Z][\w-]*)|\.([\w-]+)|\[([\w-]+)(?:(\^?=)"([^"]*)")?\]/g;
  let consumed = 0;
  for (const match of selector.matchAll(pattern)) {
    if (match.index !== consumed) throw new Error(`unsupported selector: ${selector}`);
    consumed += match[0].length;
    if (match[1] !== undefined) parts.tag = match[1].toUpperCase();
    else if (match[2] !== undefined) parts.classes.push(match[2]);
    else parts.attrs.push({ name: match[3], op: match[4], value: match[5] });
  }
  if (consumed !== selector.length) throw new Error(`unsupported selector: ${selector}`);
  return parts;
}

function matches(element, compound) {
  if (compound.tag !== undefined && element.tagName !== compound.tag) return false;
  const classes = (element.getAttribute("class") ?? "").split(/\s+/);
  if (!compound.classes.every((name) => classes.includes(name))) return false;
  return compound.attrs.every(({ name, op, value }) => {
    const actual = element.getAttribute(name);
    if (actual === null) return false;
    if (op === undefined) return true;
    if (op === "^=") return actual.startsWith(value ?? "");
    return actual === value;
  });
}

function matchesSelector(element, selector) {
  return selector.split(",").some((part) => matches(element, parseCompound(part.trim())));
}

function descendants(root) {
  const found = [];
  const visit = (node) => {
    for (const child of node.childNodes) {
      if (child.nodeType === 1) found.push(child);
      visit(child);
    }
  };
  visit(root);
  return found;
}

class FakeText extends FakeNode {
  constructor(ownerDocument, text) {
    super(ownerDocument);
    this.nodeType = 3;
    this.nodeValue = text;
  }

  get textContent() {
    return this.nodeValue;
  }

  set textContent(value) {
    this.nodeValue = value;
  }
}

class FakeElement extends FakeNode {
  constructor(ownerDocument, tagName) {
    super(ownerDocument);
    this.nodeType = 1;
    this.tagName = tagName.toUpperCase();
    this.attributes = new Map();
    this.style = { setProperty(name, value) { this[name] = value; } };
    this.focusCalls = 0;
  }

  // Only a dialog has these: a modal one is marked open, and closing it says so once.
  get open() {
    return this.tagName === "DIALOG" ? this.hasAttribute("open") : undefined;
  }

  showModal() {
    this.setAttribute("open", "");
  }

  close() {
    if (!this.hasAttribute("open")) return;
    this.removeAttribute("open");
    this.dispatchEvent(makeEvent("close", this, { bubbles: false }));
  }

  // There is no layout here, so every element is this wide unless a test says otherwise.
  get clientWidth() {
    return this.layoutWidth ?? 600;
  }

  get localName() {
    return this.tagName.toLowerCase();
  }

  // react-dom sets a select's value through its options.
  get options() {
    return this.tagName === "SELECT" ? this.querySelectorAll("option") : undefined;
  }

  setAttribute(name, value) {
    this.attributes.set(name, String(value));
  }

  getAttribute(name) {
    return this.attributes.get(name) ?? null;
  }

  removeAttribute(name) {
    this.attributes.delete(name);
  }

  hasAttribute(name) {
    return this.attributes.has(name);
  }

  get className() {
    return this.getAttribute("class") ?? "";
  }

  set className(value) {
    this.setAttribute("class", value);
  }

  get id() {
    return this.getAttribute("id") ?? "";
  }

  set id(value) {
    this.setAttribute("id", value);
  }

  get dataset() {
    const data = {};
    for (const [name, value] of this.attributes) {
      if (!name.startsWith("data-")) continue;
      data[name.slice(5).replace(/-([a-z])/g, (_, letter) => letter.toUpperCase())] = value;
    }
    return data;
  }

  get textContent() {
    return this.childNodes.map((child) => child.textContent).join("");
  }

  set textContent(value) {
    for (const child of [...this.childNodes]) this.removeChild(child);
    if (value !== "" && value !== null && value !== undefined) this.appendChild(new FakeText(this.ownerDocument, String(value)));
  }

  replaceChildren(...children) {
    for (const child of [...this.childNodes]) this.removeChild(child);
    for (const child of children) this.appendChild(child);
  }

  focus() {
    this.focusCalls += 1;
    const doc = this.ownerDocument;
    if (!this.isConnected || doc.activeElement === this) return;
    const previous = doc.activeElement;
    if (previous !== null && previous !== doc.body) {
      // A browser has the body as the active element while the old element's blur events run.
      doc.activeElement = doc.body;
      previous.dispatchEvent(makeEvent("blur", previous, { bubbles: false, relatedTarget: this }));
      previous.dispatchEvent(makeEvent("focusout", previous, { relatedTarget: this }));
    }
    doc.activeElement = this;
    this.dispatchEvent(makeEvent("focus", this, { bubbles: false }));
    this.dispatchEvent(makeEvent("focusin", this));
  }

  // The focus leaving for nowhere, as after a click on empty space.
  blur() {
    const doc = this.ownerDocument;
    if (doc.activeElement !== this) return;
    doc.activeElement = doc.body;
    this.dispatchEvent(makeEvent("blur", this, { bubbles: false }));
    this.dispatchEvent(makeEvent("focusout", this));
  }

  // No layout, so no place or size. A test that needs them gives the element its own.
  getBoundingClientRect() {
    return { top: 0, bottom: 0, height: 0 };
  }

  scrollIntoView() {
    this.scrollCalls = (this.scrollCalls ?? 0) + 1;
  }

  // A click, as the event a user's press sends to the element.
  click() {
    this.dispatchEvent(makeEvent("click", this));
  }

  closest(selector) {
    for (let node = this; node !== null && node.nodeType === 1; node = node.parentNode) {
      if (matchesSelector(node, selector)) return node;
    }
    return null;
  }

  querySelectorAll(selector) {
    return descendants(this).filter((element) => matchesSelector(element, selector));
  }

  querySelector(selector) {
    return this.querySelectorAll(selector)[0] ?? null;
  }
}

class FakeDocument extends FakeNode {
  constructor() {
    super(undefined);
    this.ownerDocument = this;
    this.nodeType = 9;
    this.documentElement = new FakeElement(this, "html");
    this.body = new FakeElement(this, "body");
    this.documentElement.appendChild(this.body);
    this.childNodes.push(this.documentElement);
    this.documentElement.parentNode = this;
    this.activeElement = this.body;
    this.visibilityState = "visible";
    this.title = "";
  }

  createElement(tag) {
    return new FakeElement(this, tag);
  }

  // The icons and the mascot are SVG.
  createElementNS(namespace, tag) {
    const element = new FakeElement(this, tag);
    element.namespaceURI = namespace;
    return element;
  }

  createTextNode(text) {
    return new FakeText(this, text);
  }

  querySelector(selector) {
    return this.querySelectorAll(selector)[0] ?? null;
  }

  getElementById(id) {
    return descendants(this).find((element) => element.getAttribute("id") === id) ?? null;
  }

  querySelectorAll(selector) {
    return descendants(this).filter((element) => matchesSelector(element, selector));
  }
}

// A window for the tests: its timers run on the controlled clock, and its document is the fake one.
export function createFakeWindow(clock) {
  const document = new FakeDocument();
  // The window's own listeners, such as beforeunload.
  const listeners = new Map();
  const window = {
    listeners,
    addEventListener: (type, listener) => { listeners.set(type, (listeners.get(type) ?? new Set()).add(listener)); },
    removeEventListener: (type, listener) => { listeners.get(type)?.delete(listener); },
    document,
    event: undefined,
    innerWidth: 1280,
    innerHeight: 800,
    setTimeout: (run, ms) => clock.setTimeout(run, ms),
    clearTimeout: (id) => { clock.clearTimeout(id); },
    setInterval: (run, ms) => clock.setInterval(run, ms),
    clearInterval: (id) => { clock.clearInterval(id); },
    matchMedia(query) {
      const text = String(query);
      const max = /\(max-width:\s*(\d+)px\)/.exec(text);
      const min = /\(min-width:\s*(\d+)px\)/.exec(text);
      return {
        matches: max !== null
          ? window.innerWidth <= Number(max[1])
          : min !== null && window.innerWidth >= Number(min[1]),
        media: text,
        addEventListener() {},
        removeEventListener() {},
        addListener() {},
        removeListener() {},
      };
    },
    // The classes the page code and react-dom test an object against with instanceof.
    Node: FakeNode,
    Element: FakeElement,
    HTMLElement: FakeElement,
    HTMLIFrameElement: class HTMLIFrameElement {},
  };
  document.defaultView = window;
  return window;
}

// Installs the window and document as globals, for react-dom and the dashboard's browser code, and returns a
// restore function that puts the globals back as they were.
export function installGlobals(window) {
  const names = ["window", "document", "Node", "Element", "HTMLElement", "IS_REACT_ACT_ENVIRONMENT"];
  const before = Object.fromEntries(names.map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)]));
  globalThis.window = window;
  globalThis.document = window.document;
  globalThis.Node = window.Node;
  globalThis.Element = window.Element;
  globalThis.HTMLElement = window.HTMLElement;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  return () => {
    for (const name of names) {
      const descriptor = before[name];
      if (descriptor === undefined) delete globalThis[name];
      else Object.defineProperty(globalThis, name, descriptor);
    }
  };
}

// The browser window losing focus while the tab stays visible: the focused element gets the blur events and stays the
// active element.
export function blurWindow(document) {
  const element = document.activeElement;
  element.dispatchEvent(makeEvent("blur", element, { bubbles: false }));
  element.dispatchEvent(makeEvent("focusout", element));
}

// Changes the page's visibility the way a browser does: the state changes, then visibilitychange is sent to the document.
export function setVisibility(document, visibilityState) {
  document.visibilityState = visibilityState;
  document.dispatchEvent(makeEvent("visibilitychange", document, { bubbles: false }));
}
