import assert from "node:assert/strict";
import { test } from "node:test";
import path from "node:path";
import { CORE_OUTSIDE_ALLOW_LIST, checkCrates } from "../crates.mjs";
import { withTempDir, writeFiles } from "./temp.mjs";

const ROOT_MANIFEST = `[workspace]
members = [{members}]
resolver = "3"

[workspace.lints.rust]
unsafe_code = "forbid"
`;

// The root of a core crate: built without the standard library, with only `alloc` (docs/engineering-rules.md).
const CORE_LIB = "#![no_std]\n\nextern crate alloc;\n";

// A crate spec: { layer, deps (TOML lines), lints, extra (TOML lines appended) }.
function crateFiles(name, { layer = "app", deps = "", lints = true, extra = "" } = {}) {
  const meta = layer === null ? "" : `\n[package.metadata.axoflow]\nlayer = "${layer}"\n`;
  const lintText = lints ? "\n[lints]\nworkspace = true\n" : "";
  const manifest = `[package]\nname = "${name}"\nversion = "0.0.0"\nedition = "2024"\n${meta}${lintText}\n[dependencies]\n${deps}\n${extra}`;
  const lib = layer === "core" ? CORE_LIB : "";
  return { [`crates/${name}/Cargo.toml`]: manifest, [`crates/${name}/src/lib.rs`]: lib };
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

// Errors for a workspace whose one core crate has the given library root and extra source files.
function coreErrors(libText, { extra = "", files = {} } = {}) {
  return withTempDir((dir) => {
    const manifest = workspace(dir, { core: { layer: "core", extra } });
    writeFiles(dir, { "crates/core/src/lib.rs": libText, ...files });
    return checkCrates(manifest);
  });
}

test("the core's outside allow-list is exactly the six crates the rules name", () => {
  assert.deepEqual(CORE_OUTSIDE_ALLOW_LIST, ["regex", "serde", "serde_json", "spin", "unicode-normalization", "url"]);
});

test("a core whose root has no no_std fails, naming the crate and the root file", () => {
  const errors = coreErrors("pub fn add() {}\n");
  assert.equal(errors.length, 1);
  assert.match(errors[0], /core crate "core" must be built without the standard library: src\/lib\.rs needs #!\[no_std\]/);
});

test("a core whose root has no_std only under a condition fails", () => {
  const errors = coreErrors('#![cfg_attr(not(test), no_std)]\nextern crate alloc;\n');
  assert.ok(errors.some((line) => /src\/lib\.rs needs #!\[no_std\]/.test(line)));
});

test("the core's library root is found from cargo metadata, not assumed to be src/lib.rs", () => {
  const errors = coreErrors("pub fn add() {}\n", { extra: '\n[lib]\npath = "src/root.rs"\n', files: { "crates/core/src/root.rs": "pub fn add() {}\n" } });
  assert.ok(errors.some((line) => /src\/root\.rs needs #!\[no_std\]/.test(line)), errors.join("\n"));
});

test("extern crate std in the core fails, naming the file", () => {
  const errors = coreErrors(CORE_LIB + "extern crate std;\n");
  assert.equal(errors.length, 1);
  assert.match(errors[0], /core crate "core": src\/lib\.rs: extern crate std is not allowed/);
});

test("extern crate std in a submodule of the core fails, naming that file", () => {
  const errors = coreErrors(CORE_LIB + "mod sub;\n", { files: { "crates/core/src/sub.rs": "extern crate std as other;\n" } });
  assert.equal(errors.length, 1);
  assert.match(errors[0], /src\/sub\.rs: extern crate std as other is not allowed/);
});

test("macro_use, a renamed and a spaced extern crate std in the core fail", () => {
  assert.match(coreErrors(CORE_LIB + "#[macro_use]\nextern crate std;\n")[0], /extern crate std is not allowed/);
  assert.match(coreErrors(CORE_LIB + "extern\n    crate\n  std ;\n")[0], /extern crate std is not allowed/);
  assert.match(coreErrors(CORE_LIB + "macro_rules! m { () => { extern crate std; }; }\n")[0], /extern crate std is not allowed/);
});

test("extern crate std directly under #[cfg(test)] in the core passes", () => {
  assert.deepEqual(coreErrors(CORE_LIB + "#[cfg(test)]\nextern crate std;\n"), []);
  assert.deepEqual(coreErrors(CORE_LIB + "#[cfg(test)] #[macro_use]\nextern crate std;\n"), []);
});

test("the same text in a line comment, a nested block comment or a string in the core passes", () => {
  const text = CORE_LIB + '// extern crate std;\n/* outer /* extern crate std; */ still */\nconst NOTE: &str = "extern crate std; include!(x)";\n';
  assert.deepEqual(coreErrors(text), []);
});

test("include! and #[path] in the core fail, because they could bring in an unread file", () => {
  const errors = coreErrors(CORE_LIB + 'include!("hidden.rs");\n#[path = "other.rs"]\nmod other;\n');
  assert.ok(errors.some((line) => /include! is not allowed/.test(line)), errors.join("\n"));
  assert.ok(errors.some((line) => /#\[path\] is not allowed/.test(line)), errors.join("\n"));
});

test("#[cfg_attr] with a path in the core fails", () => {
  const errors = coreErrors(CORE_LIB + '#[cfg_attr(unix, path = "other.rs")]\nmod other;\n');
  assert.ok(errors.some((line) => /#\[path\] is not allowed/.test(line)), errors.join("\n"));
});

test("include_str! in the core passes, since the reviewer checks files read at compile time", () => {
  assert.deepEqual(coreErrors(CORE_LIB + 'pub const TEXT: &str = include_str!("data.txt");\n'), []);
});

test("an adapter and an app may use the standard library freely", () => {
  const errors = errorsFor({
    core: { layer: "core" },
    store: { layer: "adapter", deps: path_("core") },
    main: { layer: "app", deps: `${path_("core")}\n${path_("store")}` },
  });
  assert.deepEqual(errors, []);
  const withStd = withTempDir((dir) => {
    const manifest = workspace(dir, { core: { layer: "core" }, store: { layer: "adapter", deps: path_("core") } });
    writeFiles(dir, {
      "crates/store/src/lib.rs": "extern crate std;\nextern crate core as c;\npub fn read() -> bool { std::fs::exists(\"x\").is_ok() }\n",
    });
    return checkCrates(manifest);
  });
  assert.deepEqual(withStd, []);
});
