import react from "@vitejs/plugin-react";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";

const appDir = path.dirname(fileURLToPath(import.meta.url));

// The local backend's dashboard listener (apps/backend, `serve`), and the login that may create its first account. On the server the
// login comes from Tailscale Serve; here the development server adds it, so the check runs the same way. The proxy and
// the login are in the development server only: a production build contains neither.
const DEV_BACKEND = "http://127.0.0.1:8788";
const DEV_LOGIN = "dev@example.com";

export default defineConfig({
  plugins: [react()],
  server: {
    fs: {
      allow: [path.resolve(appDir, "../..")],
    },
    proxy: {
      "/api": {
        target: DEV_BACKEND,
        changeOrigin: true,
        configure: (proxy) => {
          proxy.on("proxyReq", (proxyRequest, incoming) => {
            proxyRequest.setHeader("Tailscale-User-Login", process.env.AXOFLOW_DASHBOARD_LOGIN ?? DEV_LOGIN);
            // The backend takes a write only from its own page, and the proxy changes Host but not Origin. The dev
            // server's own origin becomes the backend's; any other is passed on, and refused.
            const { origin, host } = incoming?.headers ?? {};
            if (origin !== undefined && (origin === `http://${host}` || origin === `https://${host}`)) {
              proxyRequest.setHeader("Origin", DEV_BACKEND);
            }
          });
        },
      },
    },
  },
});
