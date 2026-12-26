import assert from "node:assert/strict";
import { test } from "node:test";
import path from "node:path";
import { symlinkSync } from "node:fs";
import { CORE_OUTSIDE_ALLOW_LIST, checkCrates, checkMetadata, coreSourceProblems, stripRustNonCode } from "../crates.mjs";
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
    core: { layer: "core", deps: 'regex = { version = "1", default-features = false }\nserde = { version = "1", default-features = false }' },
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

// Source problems for one file of the core, read through the same stripper the check uses.
function sourceProblems(text) {
  return coreSourceProblems(stripRustNonCode(text), "src/x.rs");
}

test("a macro that builds extern crate, a macro definition, or an alias the check cannot read fails", () => {
  assert.ok(sourceProblems("macro_rules! m { ($i:ident) => { extern crate $i; }; } m!(std);\n").length > 0);
  assert.ok(sourceProblems("macro_rules! m { ($n:ident) => { extern crate $n; }; } m!(std);\n").length > 0);
  assert.ok(sourceProblems("extern crate std as r#other;\n").length > 0);
  assert.ok(sourceProblems("extern crate alloc as a;\n").length > 0);
  assert.ok(sourceProblems("extern crate alloc; extern crate std;\n").length > 0);
  assert.ok(sourceProblems("extern crate alloc\n").length > 0);
});

test("a renamed include, a raw include and a raw path attribute fail", () => {
  assert.ok(sourceProblems('use core::include as inc;\ninc!("hidden.txt");\n').some((line) => /include/.test(line)));
  assert.ok(sourceProblems('use core::{include as inc};\n').length > 0);
  assert.ok(sourceProblems('core::include!("hidden.txt");\n').length > 0);
  assert.ok(sourceProblems('#[r#path = "hidden.txt"]\npub mod hid;\n').some((line) => /path/.test(line)));
  assert.ok(sourceProblems('#[cfg_attr(unix, r#path = "x.rs")]\nmod x;\n').length > 0);
});

test("a field or method named include or path in the core is not a problem", () => {
  const text = "pub struct Titles { pub include: Option<Vec<String>> }\nfn f(t: Titles) -> usize { t.include.unwrap_or_default().len() }\nfn path(p: &str) -> &str { p }\n";
  assert.deepEqual(sourceProblems(text), []);
});

test("an extern crate hidden by a raw C string, a wide character literal or an unusual raw string still fails", () => {
  assert.ok(sourceProblems('const A: &core::ffi::CStr = cr"\\";\nextern crate std;\n').length > 0);
  assert.ok(sourceProblems("const A: [char; 2] = ['😀', '\"'];\nextern crate std;\n").length > 0);
  assert.ok(sourceProblems('const A: &str = r##"x"# "##;\nextern crate std;\n').length > 0);
});

test("a symbolic link in the core's source fails, since its target would not be read", () => {
  const errors = withTempDir((dir) => {
    const manifest = workspace(dir, { core: { layer: "core" } });
    writeFiles(dir, { "crates/core/src/lib.rs": CORE_LIB, "crates/core/elsewhere/hidden.rs": "extern crate std;\n" });
    symlinkSync(path.join(dir, "crates/core/elsewhere"), path.join(dir, "crates/core/src/linked"));
    return checkCrates(manifest);
  });
  assert.ok(errors.some((line) => /symbolic link .*linked is not allowed/.test(line)), errors.join("\n"));
});

test("a root with no_std inside a module, or a conditional root, fails", () => {
  assert.ok(coreErrors("extern crate alloc;\n#[cfg(any())]\nmod hidden {\n#![no_std]\n}\n").some((line) => /needs #!\[no_std\]/.test(line)));
  assert.ok(coreErrors("#![cfg(any())]\n#![no_std]\nextern crate alloc;\n").some((line) => /#!\[cfg\]|may not be conditional/.test(line)));
});

test("a core dependency with default features on fails, and so does one that turns on std", () => {
  const core = (deps) => ({
    packages: [
      {
        id: "core 0.0.0",
        name: "core",
        manifest_path: "/x/core/Cargo.toml",
        metadata: { axoflow: { layer: "core" } },
        dependencies: deps,
        targets: [],
      },
    ],
    workspace_members: ["core 0.0.0"],
  });
  const manifest = "[lints]\nworkspace = true\n";
  const read = () => manifest;
  const dep = (name, extra) => ({ name, kind: null, uses_default_features: false, features: [], ...extra });
  assert.deepEqual(checkMetadata(core([dep("url")]), read), []);
  const withDefaults = checkMetadata(core([dep("url", { uses_default_features: true })]), read);
  assert.ok(withDefaults.some((line) => /"url" with default features on/.test(line)), withDefaults.join("\n"));
  const withStd = checkMetadata(core([dep("serde", { features: ["alloc", "std"] })]), read);
  assert.ok(withStd.some((line) => /turns on feature "std" of "serde"/.test(line)), withStd.join("\n"));
  const devDefaults = checkMetadata(core([dep("serde_json", { kind: "dev", uses_default_features: true })]), read);
  assert.deepEqual(devDefaults, []);
});

// Errors for a workspace whose one core crate has the given dependencies, [features] table, library root and files.
function coreErrorsWith({ deps = "", extra = "", libText = CORE_LIB, files = {} }) {
  return withTempDir((dir) => {
    const manifest = workspace(dir, { core: { layer: "core", deps, extra } });
    writeFiles(dir, { "crates/core/src/lib.rs": libText, ...files });
    return checkCrates(manifest);
  });
}

const URL_DEP = 'url = { version = "2", default-features = false }';

test("a core feature table that turns on a dependency's std, through default or any other feature, fails", () => {
  const byDefault = coreErrorsWith({ deps: URL_DEP, extra: '\n[features]\ndefault = ["url/std"]\n' });
  assert.ok(byDefault.some((line) => /core crate "core" feature "default" turns on feature "std" of "url"/.test(line)), byDefault.join("\n"));
  const named = coreErrorsWith({ deps: URL_DEP, extra: '\n[features]\nio = ["url/std"]\n' });
  assert.ok(named.some((line) => /feature "io" turns on feature "std" of "url"/.test(line)), named.join("\n"));
  const optional = coreErrorsWith({ deps: 'url = { version = "2", default-features = false, optional = true }', extra: '\n[features]\nio = ["url?/std"]\n' });
  assert.ok(optional.some((line) => /feature "io" turns on feature "std" of "url"/.test(line)), optional.join("\n"));
});

test("a core feature table that turns on only allowed features of its dependencies passes", () => {
  const deps = 'serde_json = { version = "1", default-features = false, features = ["alloc"] }';
  assert.deepEqual(coreErrorsWith({ deps, extra: '\n[features]\ndefault = []\nio = ["serde_json/alloc"]\n' }), []);
});

test("white space between #, ! and [ in an attribute is still an attribute, so #[path] in the core fails", () => {
  assert.ok(sourceProblems('#[rustfmt::skip]\n# [path = "hidden.txt"]\npub mod hid;\n').some((line) => /#\[path\] is not allowed/.test(line)));
  assert.ok(sourceProblems('#\n\t[path = "hidden.txt"]\npub mod hid;\n').some((line) => /#\[path\] is not allowed/.test(line)));
  assert.ok(sourceProblems('# /* x */ [cfg_attr(unix, path = "x.rs")]\nmod x;\n').some((line) => /#\[path\] is not allowed/.test(line)));
});

test("extern crate std after a spaced #[cfg(test)] is still under cfg(test), and stacked attributes keep working", () => {
  assert.deepEqual(sourceProblems("# [cfg(test)]\nextern crate std;\n"), []);
  assert.deepEqual(sourceProblems("#[cfg(test)] #[macro_use]\nextern crate std;\n"), []);
});

test("Rust's white space around extern crate is matched, so U+0085 and the bidi marks do not hide it", () => {
  assert.ok(sourceProblems("extern\u0085crate std;\n").some((line) => /extern crate/.test(line)));
  assert.ok(sourceProblems("extern\u200Ecrate std;\n").some((line) => /extern crate/.test(line)));
  assert.ok(sourceProblems("#[rustfmt::skip]\nextern\u200Fcrate\u0085std;\n").some((line) => /extern crate/.test(line)));
});

test("a string that follows a number is a string, so the code after it is still read", () => {
  assert.ok(sourceProblems('stringify!(1"+");\nextern crate std;\n').some((line) => /extern crate std is not allowed/.test(line)));
});

test("a raw identifier followed by a string does not start a raw string, so the code after it is still read", () => {
  assert.ok(sourceProblems(String.raw`stringify!(r#r"\"");` + "\nextern crate std;\n").some((line) => /extern crate std is not allowed/.test(line)));
});

test("a lifetime followed by a string does not start a raw string, so the code after it is still read", () => {
  assert.ok(sourceProblems(String.raw`fn f<'r>() { stringify!('r"\""); }` + "\nextern crate std;\n").some((line) => /extern crate std is not allowed/.test(line)));
});

test("a first-line shebang is not code, but a first line that is an attribute is", () => {
  assert.ok(sourceProblems('#!/x "\nextern crate std;\n').some((line) => /extern crate std is not allowed/.test(line)));
  const errors = coreErrorsWith({ libText: "#!/x #![no_std]\nextern crate alloc;\n" });
  assert.ok(errors.some((line) => /src\/lib\.rs needs #!\[no_std\]/.test(line)), errors.join("\n"));
});

test("a source file whose name differs only in case from .rs is read, since a case-insensitive disk compiles it", () => {
  const errors = coreErrorsWith({ files: { "crates/core/src/sub.RS": "extern crate std;\n" }, libText: CORE_LIB + "mod sub;\n" });
  assert.ok(errors.some((line) => /src\/sub\.RS: extern crate std is not allowed/.test(line)), errors.join("\n"));
});

test("env! and option_env! in the core fail, since they read the build machine's environment at compile time", () => {
  assert.ok(sourceProblems('pub const HOME: &str = env!("HOME");\n').some((line) => /env! and option_env! are not allowed/.test(line)));
  assert.ok(sourceProblems('pub const USER: Option<&str> = option_env!("USER");\n').some((line) => /env! and option_env!/.test(line)));
  assert.ok(sourceProblems('pub const HOME: &str = env ! ( "HOME" );\n').some((line) => /env! and option_env!/.test(line)));
  assert.deepEqual(sourceProblems("fn f(env: u8) -> bool { env != 2 }\n"), []);
});
