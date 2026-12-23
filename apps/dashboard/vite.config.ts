import react from "@vitejs/plugin-react";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";

const appDir = path.dirname(fileURLToPath(import.meta.url));

// The local backend's dashboard listener (apps/backend, `serve`), and the login it is set to allow. On the server the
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
          proxy.on("proxyReq", (proxyRequest) => {
            proxyRequest.setHeader("Tailscale-User-Login", process.env.AXOFLOW_DASHBOARD_LOGIN ?? DEV_LOGIN);
          });
        },
      },
    },
  },
});
