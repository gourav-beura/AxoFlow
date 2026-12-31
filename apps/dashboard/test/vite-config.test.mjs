// AC9 and AC13: the built page's asset URLs start at the root, the development proxy sends /api to the local dashboard listener with the development login, and a production
// build holds neither the proxy nor the login.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(path.join(appDir, "package.json"));
const viteBin = path.join(path.dirname(require.resolve("vite/package.json")), "bin", "vite.js");

test("the development server proxies /api to the local backend and adds the development login", async () => {
  const { default: config, apiProxyTarget } = await import(path.join(appDir, "vite.config.ts"));
  assert.equal(apiProxyTarget({}), "http://127.0.0.1:8788");
  assert.equal(apiProxyTarget({ AXOFLOW_DASHBOARD_ADDR: "127.0.0.1:8799" }), "http://127.0.0.1:8799");
  assert.equal(apiProxyTarget({ AXOFLOW_DASHBOARD_ADDR: "[::1]:8799" }), "http://[::1]:8799");
  assert.throws(
    () => apiProxyTarget({ AXOFLOW_DASHBOARD_ADDR: "203.0.113.7:8788" }),
    /loopback/,
  );
  assert.throws(
    () => apiProxyTarget({ AXOFLOW_DASHBOARD_ADDR: "localhost:8788" }),
    /loopback/,
  );
  const api = config.server.proxy["/api"];
  assert.equal(api.target, "http://127.0.0.1:8788");
  assert.equal(api.changeOrigin, true);
  const setHeader = [];
  const proxy = { on: (event, handler) => setHeader.push([event, handler]) };
  api.configure(proxy);
  const [[event, handler]] = setHeader;
  assert.equal(event, "proxyReq");
  const headers = {};
  handler({ setHeader: (name, value) => (headers[name] = value) });
  assert.deepEqual(headers, { "Tailscale-User-Login": "dev@example.com" });
});

test("the proxy gives the backend its own origin for the dev server's writes, and passes any other on", async () => {
  const { default: config } = await import(path.join(appDir, "vite.config.ts"));
  let handler;
  config.server.proxy["/api"].configure({ on: (_event, run) => (handler = run) });
  const sent = (origin) => {
    const headers = {};
    handler({ setHeader: (name, value) => (headers[name] = value) }, { headers: { host: "localhost:5173", origin } });
    return headers.Origin;
  };
  assert.equal(sent("http://localhost:5173"), "http://127.0.0.1:8788");
  assert.equal(sent("https://evil.example"), undefined);
  assert.equal(sent("null"), undefined);
  assert.equal(sent(undefined), undefined);
});

test("a production build contains neither the proxy nor the development login", () => {
  const outDir = mkdtempSync(path.join(tmpdir(), "axoflow-dashboard-build-"));
  try {
    execFileSync(
      process.execPath,
      [viteBin, "build", "--outDir", outDir, "--emptyOutDir"],
      { cwd: appDir, stdio: "pipe" },
    );
    const text = readAll(outDir);
    assert.ok(text.includes("<div id=\"root\""), "the build wrote an index page");
    // The backend serves this build at the origin's root, as the image builds it: no /job-dev/ or /jobs/ prefix.
    const page = readFileSync(path.join(outDir, "index.html"), "utf8");
    const assets = [...page.matchAll(/(?:src|href)="([^"]*)"/g)].map((match) => match[1]);
    assert.ok(assets.length > 0, "the page names its assets");
    for (const url of assets) assert.match(url, /^\/(?!job-dev\/|jobs\/)/, url);
    assert.ok(!text.includes("Tailscale-User-Login"), "the build names the login header");
    assert.ok(!text.includes("dev@example.com"), "the build holds the development login");
    assert.ok(!text.includes("127.0.0.1:8788"), "the build holds the development proxy target");
  } finally {
    rmSync(outDir, { recursive: true, force: true });
  }
});

test("a default production build holds no sample job and no sample label, and asks the API", () => {
  const outDir = mkdtempSync(path.join(tmpdir(), "axoflow-dashboard-default-"));
  const env = { ...process.env };
  delete env.VITE_AXOFLOW_DATA;
  try {
    execFileSync(process.execPath, [viteBin, "build", "--outDir", outDir, "--emptyOutDir"], { cwd: appDir, stdio: "pipe", env });
    const text = readAll(outDir);
    assert.equal(text.includes("Northwind Analytics"), false, "the build holds a sample job");
    assert.equal(text.replaceAll("Preview, sample data", "").includes("Sample data"), false, "the build holds the sample label");
    assert.equal(text.includes("Preview, sample data"), true, "the build holds the preview label");
    assert.equal(text.includes("Priya Raman"), false, "the build holds the sample profile");
    assert.equal(text.includes("ANTHROPIC_API_KEY"), false, "the build names the key setting");
    assert.equal(text.includes("api.anthropic.com"), false, "the build holds an Anthropic address");
    // The request code is the only place that sends "no-store" requests; "/api/jobs" also appears in the bundled contract.
    assert.match(text, /cache:`no-store`,signal:/, "the build holds the request code");
  } finally {
    rmSync(outDir, { recursive: true, force: true });
  }
});

test("the sample build holds no Run now request, and the live build does", () => {
  const sample = mkdtempSync(path.join(tmpdir(), "axoflow-dashboard-samples-"));
  const live = mkdtempSync(path.join(tmpdir(), "axoflow-dashboard-live-"));
  try {
    const env = { ...process.env, VITE_AXOFLOW_DATA: "samples" };
    execFileSync(process.execPath, [viteBin, "build", "--outDir", sample, "--emptyOutDir"], { cwd: appDir, stdio: "pipe", env });
    // The bundled contract names every route, so the check looks for the request itself: the path sent with {} as the body.
    const request = /`\/api\/pull\/start`,\{\}/;
    assert.equal(request.test(readAll(sample)), false, "the sample build holds the Run now request");
    delete env.VITE_AXOFLOW_DATA;
    execFileSync(process.execPath, [viteBin, "build", "--outDir", live, "--emptyOutDir"], { cwd: appDir, stdio: "pipe", env });
    assert.equal(request.test(readAll(live)), true, "the live build lacks the Run now request");
  } finally {
    rmSync(sample, { recursive: true, force: true });
    rmSync(live, { recursive: true, force: true });
  }
});

function readAll(dir) {
  let text = "";
  for (const name of readdirSync(dir)) {
    const file = path.join(dir, name);
    text += statSync(file).isDirectory() ? readAll(file) : readFileSync(file, "utf8");
  }
  return text;
}
