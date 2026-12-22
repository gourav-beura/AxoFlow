import assert from "node:assert/strict";
import { test } from "node:test";
import path from "node:path";
import { checkCrates } from "../crates.mjs";
import { withTempDir, writeFiles } from "./temp.mjs";

const ROOT_MANIFEST = `[workspace]
members = [{members}]
resolver = "3"

[workspace.lints.rust]
unsafe_code = "forbid"
`;

// A crate spec: { layer, deps (TOML lines), lints, extra (TOML lines appended) }.
function crateFiles(name, { layer = "app", deps = "", lints = true, extra = "" } = {}) {
  const meta = layer === null ? "" : `\n[package.metadata.axoflow]\nlayer = "${layer}"\n`;
  const lintText = lints ? "\n[lints]\nworkspace = true\n" : "";
  const manifest = `[package]\nname = "${name}"\nversion = "0.0.0"\nedition = "2024"\n${meta}${lintText}\n[dependencies]\n${deps}\n${extra}`;
  return { [`crates/${name}/Cargo.toml`]: manifest, [`crates/${name}/src/lib.rs`]: "" };
}

function workspace(dir, crates) {
  const names = Object.keys(crates);
  const members = names.map((name) => `"crates/${name}"`).join(", ");
  const files = { "Cargo.toml": ROOT_MANIFEST.replace("{members}", members) };
  for (const name of names) Object.assign(files, crateFiles(name, crates[name]));
  writeFiles(dir, files);
  return path.join(dir, "Cargo.toml");
}

function errorsFor(crates) {
  return withTempDir((dir) => checkCrates(workspace(dir, crates)));
}

const path_ = (name) => `${name} = { path = "../${name}" }`;

test("a correct workspace with a core, an adapter and an app passes", () => {
  const errors = errorsFor({
    core: { layer: "core", deps: 'regex = "1"\nserde = "1"' },
    store: { layer: "adapter", deps: path_("core") },
    main: { layer: "app", deps: `${path_("core")}\n${path_("store")}` },
  });
  assert.deepEqual(errors, []);
});

test("a core that depends on an adapter fails, naming both crates", () => {
  const errors = errorsFor({
    core: { layer: "core", deps: path_("store") },
    store: { layer: "adapter", deps: "" },
    main: { layer: "app", deps: `${path_("core")}\n${path_("store")}` },
  });
  assert.equal(errors.length, 1);
  assert.match(errors[0], /core crate "core" has a dependency on adapter crate "store"/);
});

test("an adapter that depends on another adapter fails", () => {
  const errors = errorsFor({
    core: { layer: "core" },
    store: { layer: "adapter", deps: `${path_("core")}\n${path_("feed")}` },
    feed: { layer: "adapter", deps: path_("core") },
    main: { layer: "app", deps: `${path_("core")}\n${path_("store")}` },
  });
  assert.equal(errors.length, 1);
  assert.match(errors[0], /adapter crate "store" has a dependency on adapter crate "feed"/);
});

test("an adapter that depends on an app fails", () => {
  const errors = errorsFor({
    core: { layer: "core" },
    store: { layer: "adapter", deps: `${path_("core")}\n${path_("main")}` },
    main: { layer: "app", deps: `${path_("core")}\n${path_("store")}` },
  });
  assert.equal(errors.length, 1);
  assert.match(errors[0], /adapter crate "store" has a dependency on app crate "main"/);
});

test("an app that depends on another app fails", () => {
  const errors = errorsFor({
    core: { layer: "core" },
    main: { layer: "app", deps: path_("other") },
    other: { layer: "app", deps: path_("core") },
  });
  assert.equal(errors.length, 1);
  assert.match(errors[0], /app crate "main" has a dependency on app crate "other"/);
});

test("a wrong direction that is only a dev dependency fails", () => {
  const errors = errorsFor({
    core: { layer: "core" },
    store: { layer: "adapter", deps: path_("core"), extra: `\n[dev-dependencies]\n${path_("main")}\n` },
    main: { layer: "app", deps: `${path_("core")}\n${path_("store")}` },
  });
  assert.equal(errors.length, 1);
  assert.match(errors[0], /adapter crate "store" has a dev dependency on app crate "main"/);
});

test("an optional wrong-direction dependency fails, even though it is off by default", () => {
  const errors = errorsFor({
    core: { layer: "core" },
    store: {
      layer: "adapter",
      deps: `${path_("core")}\nmain = { path = "../main", optional = true }`,
    },
    main: { layer: "app", deps: `${path_("core")}\n${path_("store")}` },
  });
  assert.equal(errors.length, 1);
  assert.match(errors[0], /adapter crate "store" has a dependency on app crate "main"/);
});

test("a platform-specific wrong-direction dependency fails, naming it as a dependency", () => {
  const errors = errorsFor({
    core: { layer: "core" },
    store: {
      layer: "adapter",
      deps: path_("core"),
      extra: `\n[target.'cfg(unix)'.dependencies]\nmain = { path = "../main" }\n`,
    },
    main: { layer: "app", deps: `${path_("core")}\n${path_("store")}` },
  });
  assert.equal(errors.length, 1);
  assert.match(errors[0], /adapter crate "store" has a dependency on app crate "main"/);
});

test("an app that depends on an adapter through an optional dependency passes", () => {
  const errors = errorsFor({
    core: { layer: "core" },
    store: { layer: "adapter", deps: path_("core") },
    main: {
      layer: "app",
      deps: `${path_("core")}\nstore = { path = "../store", optional = true }`,
    },
  });
  assert.deepEqual(errors, []);
});

test("a renamed wrong-direction dependency is still caught by its real crate name", () => {
  const errors = errorsFor({
    core: { layer: "core" },
    store: { layer: "adapter", deps: `${path_("core")}\nalias = { package = "main", path = "../main" }` },
    main: { layer: "app", deps: `${path_("core")}\n${path_("store")}` },
  });
  assert.equal(errors.length, 1);
  assert.match(errors[0], /adapter crate "store" has a dependency on app crate "main"/);
});

test("a core dependency outside the allow-list fails, naming the crate", () => {
  const errors = errorsFor({
    core: { layer: "core", deps: 'anyhow = "1"' },
  });
  assert.equal(errors.length, 1);
  assert.match(errors[0], /core crate "core" has a dependency on "anyhow", which is not on the core's allow-list/);
});

test("a crate with no layer fails, naming the crate", () => {
  const errors = errorsFor({ core: { layer: "core" }, loose: { layer: null } });
  assert.ok(errors.some((line) => /crate "loose" has no valid \[package.metadata.axoflow\] layer/.test(line)));
});

test("an unknown layer fails, naming the crate", () => {
  const errors = errorsFor({ core: { layer: "core" }, odd: { layer: "service" } });
  assert.ok(errors.some((line) => /crate "odd" has no valid .* layer \(got "service"\)/.test(line)));
});

test("a workspace with no core fails", () => {
  const errors = errorsFor({ store: { layer: "adapter" }, main: { layer: "app" } });
  assert.ok(errors.includes("there must be exactly one core crate, found 0"));
});

test("a workspace with two cores fails", () => {
  const errors = errorsFor({ core: { layer: "core" }, other: { layer: "core" } });
  assert.ok(errors.includes("there must be exactly one core crate, found 2"));
});

test("a crate without the shared lints fails, naming the crate", () => {
  const errors = errorsFor({ core: { layer: "core" }, bare: { layer: "app", lints: false } });
  assert.ok(errors.includes('crate "bare" must set [lints] workspace = true so it gets the shared lints'));
});
