import react from "@vitejs/plugin-react";
import { readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig, type Plugin } from "vite";

const appDir = path.dirname(fileURLToPath(import.meta.url));

// The local backend's dashboard listener (apps/backend, `serve`), and the login that may create its first account. On the server the
// login comes from Tailscale Serve; here the development server adds it, so the check runs the same way. The proxy and
// the login are in the development server only: a production build contains neither.
const DEV_BACKEND = "http://127.0.0.1:8788";
const DEV_LOGIN = "dev@example.com";

/// The backend dashboard the development `/api` proxy talks to. `AXOFLOW_DASHBOARD_ADDR` follows a harness that picked
/// another loopback port, and is refused unless it is a loopback IP; with it unset the existing default stays
/// `http://127.0.0.1:8788`.
export function apiProxyTarget(env: NodeJS.Dict<string> = process.env): string {
  const addr = env.AXOFLOW_DASHBOARD_ADDR?.trim();
  if (!addr) {
    return DEV_BACKEND;
  }
  if (!loopbackDashboardAddr(addr)) {
    throw new Error(
      "AXOFLOW_DASHBOARD_ADDR must be a loopback IP and port (127.0.0.1:8788 or [::1]:8788)",
    );
  }
  return `http://${addr}`;
}

function loopbackDashboardAddr(addr: string): boolean {
  const v4 = /^127\.0\.0\.1:(\d+)$/.exec(addr);
  if (v4) {
    const port = Number(v4[1]);
    return port > 0 && port <= 65535;
  }
  const v6 = /^\[::1\]:(\d+)$/.exec(addr);
  if (v6) {
    const port = Number(v6[1]);
    return port > 0 && port <= 65535;
  }
  return false;
}

const backend = apiProxyTarget();

// The data PDF.js asks for only when a PDF needs it: character maps, stand-ins for the standard fonts, and the image
// decoders that scanned pages use. They are served from the dashboard's own origin, at assets/pdfjs/. The script sandbox
// (quickjs) is left out.
function pdfjsData(): Plugin {
  const root = path.dirname(createRequire(import.meta.url).resolve("pdfjs-dist/package.json"));
  const files = new Map(
    ["cmaps", "standard_fonts", "wasm"].flatMap((folder) =>
      readdirSync(path.join(root, folder))
        .filter((name) => !name.startsWith("quickjs") && !name.startsWith("LICENSE_QUICKJS"))
        .map((name) => [`assets/pdfjs/${folder}/${name}`, path.join(root, folder, name)] as const),
    ),
  );
  return {
    name: "axoflow-pdfjs-data",
    configureServer(server) {
      server.middlewares.use((request, response, next) => {
        const file = files.get((request.url ?? "").slice(server.config.base.length).split("?")[0] ?? "");
        if (file === undefined) {
          next();
          return;
        }
        const type = file.endsWith(".js") ? "text/javascript" : "application/octet-stream";
        response.setHeader("Content-Type", type);
        response.end(readFileSync(file));
      });
    },
    generateBundle() {
      for (const [fileName, file] of files) this.emitFile({ type: "asset", fileName, source: readFileSync(file) });
    },
  };
}

export default defineConfig({
  plugins: [react(), pdfjsData()],
  server: {
    fs: {
      allow: [path.resolve(appDir, "../..")],
    },
    proxy: {
      "/api": {
        target: backend,
        changeOrigin: true,
        configure: (proxy) => {
          proxy.on("proxyReq", (proxyRequest, incoming) => {
            proxyRequest.setHeader("Tailscale-User-Login", process.env.AXOFLOW_DASHBOARD_LOGIN ?? DEV_LOGIN);
            // The backend takes a write only from its own page, and the proxy changes Host but not Origin. The dev
            // server's own origin becomes the backend's; any other is passed on, and refused.
            const { origin, host } = incoming?.headers ?? {};
            if (origin !== undefined && (origin === `http://${host}` || origin === `https://${host}`)) {
              proxyRequest.setHeader("Origin", backend);
            }
          });
        },
      },
    },
  },
});
