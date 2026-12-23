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
  for (const match of html.matchAll(/<a\b([^>]*)class="kc"([^>]*)>([\s\S]*?)<\/a>/g)) {
    const attrs = `${match[1]}${match[2]}`;
    const href = /href="([^"]*)"/.exec(attrs)?.[1] ?? "";
    const path = href.split(/[?#]/, 1)[0] ?? "";
    const id = /\/jobs\/([^/]+)\/?$/.exec(path)?.[1];
    cards.push({ id, href, html: match[3], text: visibleText(match[3]) });
  }
  return cards;
}

export function jobFieldList(html) {
  const section = /<h2 class="h">Job<\/h2>([\s\S]*?)<\/section>/.exec(html)?.[1] ?? "";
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
