// Renders AppRoutes to HTML through Vite SSR so checks see the screen, not source text.
import path from "node:path";
import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";

const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

// `samples: true` renders the sample build (VITE_AXOFLOW_DATA=samples), `samples: false` the API build. The setting is
// given explicitly so a .env file or the caller's environment cannot choose it.
export async function createRenderer(options = {}) {
  const before = process.env.VITE_AXOFLOW_DATA;
  if (options.samples === true) process.env.VITE_AXOFLOW_DATA = "samples";
  else delete process.env.VITE_AXOFLOW_DATA;
  let vite;
  let App;
  let AppRoutes;
  let StaticRouter;
  try {
    vite = await createServer({
      configFile: path.join(appDir, "vite.config.ts"),
      root: appDir,
      appType: "custom",
      logLevel: "error",
      ...(options.base === undefined ? {} : { base: options.base }),
      server: {
        middlewareMode: true,
        watch: { ignored: ["**"] },
        hmr: false,
      },
    });
    // Vite reads the setting when the modules load, so it is restored only after they are loaded.
    [{ App, AppRoutes }, { StaticRouter }] = await Promise.all([
      vite.ssrLoadModule("/src/app/App.tsx"),
      vite.ssrLoadModule("react-router"),
    ]);
  } finally {
    if (before === undefined) delete process.env.VITE_AXOFLOW_DATA;
    else process.env.VITE_AXOFLOW_DATA = before;
  }

  return {
    html(url, basename) {
      const props = basename === undefined ? { location: url } : { location: url, basename };
      return renderToString(createElement(StaticRouter, props, createElement(AppRoutes)));
    },
    htmlFromApp(url) {
      const basename = App().props.basename;
      const props = basename === undefined ? { location: url } : { location: url, basename };
      return renderToString(createElement(StaticRouter, props, createElement(AppRoutes)));
    },
    // Renders one exported component, with the router around it, for the screen states that need props or data.
    async component(modulePath, name, props = {}, url = "/") {
      const mod = await vite.ssrLoadModule(modulePath);
      const Component = mod[name];
      return renderToString(createElement(StaticRouter, { location: url }, createElement(Component, props)));
    },
    // The module as Vite loads it for the server, so the tests can render the app's own components with React's client.
    load(modulePath) {
      return vite.ssrLoadModule(modulePath);
    },
    async close() {
      await vite.close();
    },
  };
}

export function visibleText(html) {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&#x27;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/\s+/g, " ")
    .trim();
}

const ACTION_NAME =
  /^(skip|save|pause|resume|approve|send back|send-back|answer|mark submitted|restore|bring back|record outcome|record-outcome)$/i;

export function actionControls(html) {
  const found = [];
  for (const match of html.matchAll(/<(button|a)\b([^>]*)>([\s\S]*?)<\/\1>/gi)) {
    const label = visibleText(match[3] ?? "");
    const aria = /aria-label="([^"]*)"/.exec(match[2] ?? "");
    for (const name of [label, aria?.[1]]) {
      if (name !== undefined && ACTION_NAME.test(name.trim())) found.push(name.trim());
    }
  }
  return found;
}

export function hasInput(html) {
  return /<input\b|<textarea\b/i.test(html);
}

export function jobCards(html) {
  const cards = [];
  for (const match of html.matchAll(/<a\b([^>]*)class="kc(?: [^"]*)?"([^>]*)>([\s\S]*?)<\/a>/g)) {
    const attrs = `${match[1]}${match[2]}`;
    const href = /href="([^"]*)"/.exec(attrs)?.[1] ?? "";
    const path = href.split(/[?#]/, 1)[0] ?? "";
    const id = /\/jobs\/([^/]+)\/?$/.exec(path)?.[1];
    cards.push({ id, href, html: match[3], text: visibleText(match[3]) });
  }
  return cards;
}

// The rows of the job page's Details card.
export function jobFieldList(html) {
  const section = /<h2 class="h">Details<\/h2>([\s\S]*?)<\/section>/.exec(html)?.[1] ?? "";
  return [...section.matchAll(/<dt>([\s\S]*?)<\/dt>\s*<dd>([\s\S]*?)<\/dd>/g)].map((match) => ({
    label: visibleText(match[1]),
    value: visibleText(match[2]),
  }));
}

export function afterHeading(html, heading) {
  const escaped = heading.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const re = new RegExp(`<h2 class="h">${escaped}<\\/h2>([\\s\\S]*?)(?=<h2 class="h">|$)`);
  return re.exec(html)?.[1] ?? "";
}

export function boardColumns(html) {
  const columns = [];
  for (const match of html.matchAll(/<section\b([^>]*)>([\s\S]*?)<\/section>/g)) {
    const name = /data-column="([^"]*)"/.exec(match[1])?.[1];
    if (name === undefined) continue;
    columns.push({ column: name, cards: jobCards(match[2]) });
  }
  return columns;
}

// Renders the app at a route with React's client into the fake DOM. The test answers each request, runs the clock and
// presses what a user would. `dom` is what fakeDom.mjs exports and `fakes` what fakes.mjs exports.
export async function createApp({ samples = false } = {}) {
  const dom = await import("./fakeDom.mjs");
  const { fakeClock, flush } = await import("./fakes.mjs");
  const originalFetch = globalThis.fetch;
  const renderer = await createRenderer({ samples });
  const app = await renderer.load("/src/app/App.tsx");
  const router = await renderer.load("react-router");
  const live = await renderer.load("/src/components/liveResource.ts");
  const { draft } = await renderer.load("/src/features/profile/draft.ts");
  const { answersDraft } = await renderer.load("/src/features/profile/answersDraft.ts");
  const { forgetPresses } = await renderer.load("/src/components/applyQueue.ts");
  const React = await import("react");
  // react-dom reads the window when it loads, so a window is installed before it is imported.
  const restore = dom.installGlobals(dom.createFakeWindow(fakeClock()));
  const { createRoot } = await import("react-dom/client");

  return {
    renderer,
    React,
    async mount(url, { strict = false, width } = {}) {
      live.forgetCachedPages();
      draft.reset();
      answersDraft.reset();
      forgetPresses();
      const clock = fakeClock();
      const window = dom.createFakeWindow(clock);
      if (width !== undefined) window.innerWidth = width;
      dom.installGlobals(window);
      const requests = [];
      globalThis.fetch = (path, init) =>
        new Promise((resolve, reject) => {
          requests.push({ url: path, init, resolve, reject });
          init.signal?.addEventListener("abort", () => { reject(new Error("aborted")); });
        });
      const doc = window.document;
      const container = doc.createElement("div");
      doc.body.appendChild(container);
      const root = createRoot(container);
      // Stands beside the routes, to read the address and to go back as the browser's Back does.
      let navigate;
      let location;
      const Probe = () => {
        navigate = router.useNavigate();
        location = router.useLocation();
        return null;
      };
      const tree = React.createElement(
        router.MemoryRouter,
        { initialEntries: [url] },
        React.createElement(app.AppRoutes),
        React.createElement(Probe),
      );
      await React.act(async () => {
        root.render(strict ? React.createElement(React.StrictMode, null, tree) : tree);
      });
      const act = (run) => React.act(async () => { run(); await flush(); await flush(); });
      // The props React holds for an element, to call a handler the fake DOM has no event for.
      const props = (element) => element[Object.keys(element).find((key) => key.startsWith("__reactProps$"))];
      return {
        window,
        doc,
        requests,
        act,
        props,
        address: () => `${location.pathname}${location.search}`,
        back: () => act(() => { navigate(-1); }),
        // Answers the oldest unanswered request for the address.
        async answer(address, status, body) {
          const request = requests.find((item) => item.url === address && !item.done);
          if (request === undefined) throw new Error(`no request waits for ${address}`);
          request.done = true;
          await act(() => {
            request.resolve(new Response(body === undefined ? null : JSON.stringify(body), { status }));
          });
        },
        tick: (ms) => act(() => { clock.advance(ms); }),
        click: (element) => act(() => { element.click(); }),
        button: (name) =>
          doc.body.querySelectorAll("button").find((b) => (b.getAttribute("aria-label") ?? b.textContent) === name),
        go: (name) => act(() => { doc.getElementById("side").querySelectorAll("a").find((a) => a.textContent === name).click(); }),
        choose: async (file) => {
          await act(() => { props(doc.getElementById("resume-file")).onChange({ target: { files: [file], value: "" } }); });
          await act(() => {});
        },
        // The mascot in the sidebar.
        mood: () => doc.getElementById("side").querySelector("svg.axo").getAttribute("class").split(" ")[1],
        unmount: () => React.act(async () => { root.unmount(); }),
      };
    },
    async close() {
      restore();
      globalThis.fetch = originalFetch;
      await renderer.close();
    },
  };
}
