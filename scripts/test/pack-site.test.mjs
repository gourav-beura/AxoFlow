import assert from "node:assert/strict";
import { mkdirSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { environments, packSite } from "../pack-site.mjs";
import { withTempDir } from "./temp.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

function packedHtml(out) {
  return readFileSync(path.join(out, "index.html"), "utf8");
}

function packedCss(out) {
  const assets = path.join(out, "assets");
  const name = readdirSync(assets).find((file) => file.endsWith(".css"));
  assert.ok(name, "packed site must include a CSS file");
  return readFileSync(path.join(assets, name), "utf8");
}

test("packSite packs the Vite production dashboard for prod", () => {
  withTempDir((dir) => {
    const out = path.join(dir, "site");
    const packed = packSite({ root, environment: "prod", commit: "abc123", out });
    assert.deepEqual(packed, environments.prod);
    assert.equal(environments.prod.path, "/jobs/");
    const html = packedHtml(out);
    assert.match(html, /id="root"/);
    assert.doesNotMatch(html, /AxoFlow working prototype/);
    assert.match(html, /<script[^>]+src="\/jobs\//);
    assert.match(html, /href="\/jobs\/[^"]+\.css"/);
    assert.match(html, /rel="icon"[^>]+href="\/jobs\//);
    const assets = readdirSync(path.join(out, "assets"));
    assert.ok(assets.some((file) => file.endsWith(".js")));
    assert.ok(assets.some((file) => file.endsWith(".css")));
    assertCssUnderBase(packedCss(out), "/jobs/");
    assert.deepEqual(JSON.parse(readFileSync(path.join(out, "release.json"), "utf8")), {
      environment: "prod",
      commit: "abc123",
      site: "dashboard",
    });
  });
});

// Whatever the stylesheet loads is inline or under the site's own path.
function assertCssUnderBase(css, base) {
  for (const [, address] of css.matchAll(/url\(\s*["']?([^"')]+)/g)) {
    assert.ok(address.startsWith("data:") || address.startsWith(base), address);
  }
}

test("packSite packs the Vite production dashboard for dev", () => {
  withTempDir((dir) => {
    const out = path.join(dir, "site");
    const packed = packSite({ root, environment: "dev", commit: "abc123", out });
    assert.deepEqual(packed, environments.dev);
    const html = packedHtml(out);
    assert.match(html, /id="root"/);
    assert.doesNotMatch(html, /AxoFlow working prototype/);
    assert.match(html, /<script[^>]+src="\/job-dev\//);
    assert.match(html, /href="\/job-dev\/[^"]+\.css"/);
    assert.match(html, /rel="icon"[^>]+href="\/job-dev\//);
    const assets = readdirSync(path.join(out, "assets"));
    assert.ok(assets.some((file) => file.endsWith(".js")));
    assert.ok(assets.some((file) => file.endsWith(".css")));
    assertCssUnderBase(packedCss(out), "/job-dev/");
    assert.deepEqual(JSON.parse(readFileSync(path.join(out, "release.json"), "utf8")), {
      environment: "dev",
      commit: "abc123",
      site: "dashboard",
    });
  });
});

test("packSite replaces a previous pack and rejects an unknown environment", () => {
  withTempDir((dir) => {
    const out = path.join(dir, "site");
    packSite({ root, environment: "dev", commit: "one", out });
    packSite({ root, environment: "prod", commit: "two", out });
    assert.equal(JSON.parse(readFileSync(path.join(out, "release.json"), "utf8")).commit, "two");
    assert.equal(JSON.parse(readFileSync(path.join(out, "release.json"), "utf8")).site, "dashboard");
    assert.throws(() => packSite({ root, environment: "staging", commit: "x", out }), /unknown environment/);
  });
});

function packedJs(out) {
  const assets = path.join(out, "assets");
  return readdirSync(assets)
    .filter((file) => file.endsWith(".js"))
    .map((file) => readFileSync(path.join(assets, file), "utf8"))
    .join("\n");
}

test("both sites are packed with the labelled samples and no API request, whatever the caller's environment holds", () => {
  const previous = process.env.VITE_AXOFLOW_DATA;
  process.env.VITE_AXOFLOW_DATA = "not-samples";
  try {
    for (const environment of ["dev", "prod"]) {
      withTempDir((dir) => {
        const out = path.join(dir, "site");
        packSite({ root, environment, commit: "abc123", out });
        const js = packedJs(out);
        assert.match(js, /Sample data/, `${environment} must show the sample label`);
        assert.match(js, /Northwind Analytics/, `${environment} must hold the samples`);
        assert.match(js, /Priya Raman/, `${environment} must hold the sample profile`);
        assert.match(js, /Example Staffing Co/, `${environment} must hold the sample answers`);
        // The request code is left out of the sample build, so no /api request can be sent from it.
        assert.doesNotMatch(js, /cache:`no-store`/, `${environment} must send no API request`);
      });
    }
  } finally {
    if (previous === undefined) delete process.env.VITE_AXOFLOW_DATA;
    else process.env.VITE_AXOFLOW_DATA = previous;
  }
});

test("packSite requires commit and fails when the dashboard production build cannot be produced", () => {
  withTempDir((dir) => {
    const out = path.join(dir, "site");
    assert.throws(() => packSite({ root, environment: "prod", commit: "", out }), /commit is required/);
    assert.throws(() => packSite({ root, environment: "dev", commit: "", out }), /commit is required/);
    mkdirSync(path.join(dir, "apps/dashboard"), { recursive: true });
    assert.throws(
      () => packSite({ root: dir, environment: "prod", commit: "x", out }),
      /dashboard production build/,
    );
    assert.throws(
      () => packSite({ root: dir, environment: "dev", commit: "x", out }),
      /dashboard production build/,
    );
  });
});
