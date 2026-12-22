// Renders AppRoutes to HTML through Vite SSR so checks see the screen, not source text.
import path from "node:path";
import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";

const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

export async function createRenderer() {
  const vite = await createServer({
    configFile: path.join(appDir, "vite.config.ts"),
    root: appDir,
    appType: "custom",
    logLevel: "error",
    server: {
      middlewareMode: true,
      watch: { ignored: ["**"] },
    },
  });
  const [{ AppRoutes }, { StaticRouter }] = await Promise.all([
    vite.ssrLoadModule("/src/app/App.tsx"),
    vite.ssrLoadModule("react-router"),
  ]);

  return {
    html(url) {
      return renderToString(createElement(StaticRouter, { location: url }, createElement(AppRoutes)));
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
