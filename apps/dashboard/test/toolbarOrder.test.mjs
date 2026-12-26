// Where the search field stands in the page decides where Tab goes, so it follows where the field is drawn.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { createRenderer } from "./render.mjs";
import { createFakeWindow, installGlobals } from "./fakeDom.mjs";
import { fakeClock, flush } from "./fakes.mjs";

let renderer;
let originalFetch;

before(async () => {
  originalFetch = globalThis.fetch;
  renderer = await createRenderer({ samples: false });
});
after(async () => {
  globalThis.fetch = originalFetch;
  await renderer.close();
});

async function toolbarOrder(narrow, resized) {
  const window = createFakeWindow(fakeClock());
  const restore = installGlobals(window);
  const originalMatchMedia = globalThis.matchMedia;
  let isNarrow = narrow;
  const listeners = new Set();
  globalThis.matchMedia = (query) => ({
    get matches() { return query === "(max-width: 899px)" && isNarrow; },
    addEventListener(type, listener) { listeners.add(listener); },
    removeEventListener(type, listener) { listeners.delete(listener); },
  });
  globalThis.fetch = () => new Promise(() => {});
  try {
    const React = await import("react");
    const { createRoot } = await import("react-dom/client");
    const app = await renderer.load("/src/app/App.tsx");
    const router = await renderer.load("react-router");
    const container = window.document.createElement("div");
    window.document.body.appendChild(container);
    const root = createRoot(container);
    await React.act(async () => {
      root.render(React.createElement(router.MemoryRouter, { initialEntries: ["/jobs"] }, React.createElement(app.AppRoutes)));
      await flush();
    });
    if (resized !== undefined) {
      await React.act(async () => {
        isNarrow = resized;
        for (const listener of listeners) listener();
        await flush();
      });
    }
    const toolbar = window.document.getElementById("toolbar");
    const order = toolbar
      .querySelectorAll("button, input")
      .flatMap((e) => (e.getAttribute("aria-label") === "Search jobs" ? ["search"] : e.getAttribute("class") === "ibtn" ? ["theme"] : []));
    React.act(() => { root.unmount(); });
    return order;
  } finally {
    globalThis.matchMedia = originalMatchMedia;
    restore?.();
  }
}

test("a narrow window has the search after the theme button, and a wide one before it", async () => {
  assert.deepEqual(await toolbarOrder(true), ["theme", "search"]);
  assert.deepEqual(await toolbarOrder(false), ["search", "theme"]);
});

test("an open window that crosses the narrow width moves the search", async () => {
  assert.deepEqual(await toolbarOrder(false, true), ["theme", "search"]);
  assert.deepEqual(await toolbarOrder(true, false), ["search", "theme"]);
});
