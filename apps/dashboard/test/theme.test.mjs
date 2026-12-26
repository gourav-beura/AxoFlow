// The theme follows the system until the button chooses the other one, and only that choice is stored.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, before, test } from "node:test";
import { createApp } from "./render.mjs";

const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
const script = /<script>([\s\S]*?)<\/script>/.exec(html)[1];
const KEY = "axoflow-theme";

let app;
let theme;

before(async () => {
  app = await createApp({ samples: true });
  theme = await app.renderer.load("/src/features/shell/theme.ts");
});
after(async () => { await app.close(); });

function store(initial, blocked = false) {
  const values = new Map(initial);
  const guard = () => { if (blocked) throw new Error("blocked"); };
  return {
    values,
    getItem: (key) => { guard(); return values.get(key) ?? null; },
    setItem: (key, value) => { guard(); values.set(key, value); },
    removeItem: (key) => { guard(); values.delete(key); },
  };
}

// Runs with the given storage and system theme as the browser globals.
async function withBrowser(storage, dark, run) {
  const system = { dark, listeners: new Set() };
  const matchMedia = () => ({
    get matches() { return system.dark; },
    addEventListener: (type, listener) => { system.listeners.add(listener); },
    removeEventListener: (type, listener) => { system.listeners.delete(listener); },
  });
  const names = { localStorage: storage, matchMedia };
  const before = Object.fromEntries(Object.keys(names).map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)]));
  for (const [name, value] of Object.entries(names)) Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
  try {
    await run(system);
  } finally {
    for (const [name, descriptor] of Object.entries(before)) {
      if (descriptor === undefined) delete globalThis[name];
      else Object.defineProperty(globalThis, name, descriptor);
    }
  }
}

test("the button switches the theme, stores the choice, and choosing the system theme clears it", async () => {
  for (const [dark, first, second] of [[false, "dark", "light"], [true, "light", "dark"]]) {
    const storage = store();
    await withBrowser(storage, dark, async () => {
      const page = await app.mount("/jobs");
      await page.click(page.button(`Switch to ${first} theme`));
      assert.equal(page.doc.documentElement.getAttribute("data-theme"), first);
      assert.equal(storage.values.get(KEY), first);
      await page.click(page.button(`Switch to ${second} theme`));
      assert.equal(page.doc.documentElement.getAttribute("data-theme"), null);
      assert.equal(storage.values.has(KEY), false);
      await page.unmount();
    });
  }
});

test("with no choice stored, a change of the system theme is followed while the app is open", async () => {
  await withBrowser(store(), false, async (system) => {
    const page = await app.mount("/jobs");
    assert.ok(page.button("Switch to dark theme"));
    for (const [dark, name] of [[true, "Switch to light theme"], [false, "Switch to dark theme"]]) {
      await page.act(() => {
        system.dark = dark;
        for (const run of system.listeners) run();
      });
      assert.ok(page.button(name), name);
    }
    await page.unmount();
    assert.equal(system.listeners.size, 0);
  });
});

test("under more contrast the theme button's ink outline leaves the focus ring alone", () => {
  const css = readFileSync(new URL("../src/app/app.css", import.meta.url), "utf8");
  const block = css.slice(css.indexOf("@media (prefers-contrast: more)"));
  assert.match(block, /\.ibtn:not\(:focus-visible\)\s*\{\s*outline: 1px solid var\(--ink\)/);
  assert.doesNotMatch(block, /\.ibtn\s*[,{]/);
});

test("blocked storage never throws, and the switch still works for the visit", async () => {
  await withBrowser(store([], true), false, async () => {
    const page = await app.mount("/jobs");
    await page.click(page.button("Switch to dark theme"));
    assert.equal(theme.currentTheme(), "dark");
    assert.ok(page.button("Switch to light theme"));
    await page.unmount();
  });
});

test("index.html applies a stored theme before the first paint, and ignores anything else", () => {
  assert.ok(html.indexOf("<script>") < html.indexOf('type="module"'));
  const run = (storage) => {
    const applied = [];
    new Function("localStorage", "document", script)(storage, { documentElement: { setAttribute: (...pair) => applied.push(pair) } });
    return applied;
  };
  assert.deepEqual(run(store([[KEY, "dark"]])), [["data-theme", "dark"]]);
  assert.deepEqual(run(store([[KEY, "light"]])), [["data-theme", "light"]]);
  assert.deepEqual(run(store([[KEY, "purple"]])), []);
  assert.deepEqual(run(store()), []);
  assert.deepEqual(run(store([], true)), []);
});

test("the dark tokens follow the system unless light was chosen, and apply when dark was chosen", () => {
  const css = readFileSync(new URL("../src/app/app.css", import.meta.url), "utf8");
  assert.match(css, /@media \(prefers-color-scheme: dark\)\s*\{\s*:root:not\(\[data-theme="light"\]\)/);
  assert.match(css, /:root\[data-theme="dark"\]\s*\{/);
});
