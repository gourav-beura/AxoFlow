// Checks the Cargo workspace against docs/engineering-rules.md: each crate's layer, the shared lints,
// the direction of dependencies between crates, the core's outside dependencies, and that the core is built
// without the standard library (docs/adr/0028-core-without-std.md).
// Reads dependencies from `cargo metadata`, so renamed, optional, dev, build and platform ones are seen.
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const LAYERS = ["core", "adapter", "app"];

// Which workspace crates each layer may depend on. Any other workspace dependency fails.
export const MAY_DEPEND_ON = {
  core: [],
  adapter: ["core"],
  app: ["core", "adapter"],
};

// Outside crates the core may depend on. Changing this list is a rule change: update the doc first.
export const CORE_OUTSIDE_ALLOW_LIST = ["regex", "serde", "serde_json", "spin", "unicode-normalization", "url"];

// The features the core's normal dependencies may turn on, each with default features off. Turning on `std`, or
// the defaults, is refused: `cargo metadata` reports both per dependency.
export const CORE_OUTSIDE_FEATURES = {
  regex: ["perf", "unicode"],
  serde: ["alloc", "derive"],
  serde_json: ["alloc"],
  spin: ["lazy"],
  "unicode-normalization": [],
  url: [],
};

function coreFeatureProblems(crateName, dep) {
  const problems = [];
  if (dep.uses_default_features !== false) {
    problems.push(
      `core crate "${crateName}" has a dependency on "${dep.name}" with default features on; set default-features = false, since a default feature can turn on std (docs/engineering-rules.md)`,
    );
  }
  const allowed = CORE_OUTSIDE_FEATURES[dep.name] ?? [];
  for (const feature of dep.features ?? []) {
    if (!allowed.includes(feature)) {
      problems.push(
        `core crate "${crateName}" turns on feature "${feature}" of "${dep.name}", which is not on the core's feature list (${allowed.join(", ") || "none"})`,
      );
    }
  }
  return problems;
}

// The only extern crate the core's library source may name: `extern crate alloc` gives it String, Vec and format!.
const CORE_ALLOWED_EXTERN_CRATE = "alloc";

export function hasSharedLints(manifestText) {
  let section = "";
  for (const line of manifestText.split("\n")) {
    const header = line.match(/^\s*\[([^\]]+)\]\s*(#.*)?$/);
    if (header) {
      section = header[1].trim();
      continue;
    }
    if (section === "lints" && /^\s*workspace\s*=\s*true\s*(#.*)?$/.test(line)) return true;
  }
  return false;
}

function kindName(kind) {
  return kind ?? "normal";
}

export function checkMetadata(metadata, readManifest) {
  const errors = [];
  const members = metadata.packages.filter((pkg) => metadata.workspace_members.includes(pkg.id));
  const memberNames = new Set(members.map((pkg) => pkg.name));
  const layerOf = new Map();

  for (const pkg of members) {
    const layer = pkg.metadata?.axoflow?.layer;
    if (!LAYERS.includes(layer)) {
      errors.push(
        `crate "${pkg.name}" has no valid [package.metadata.axoflow] layer (got ${JSON.stringify(layer ?? null)}); set it to core, adapter or app`,
      );
    }
    layerOf.set(pkg.name, layer);
    if (!hasSharedLints(readManifest(pkg.manifest_path))) {
      errors.push(`crate "${pkg.name}" must set [lints] workspace = true so it gets the shared lints`);
    }
  }

  const cores = members.filter((pkg) => layerOf.get(pkg.name) === "core");
  if (cores.length !== 1) {
    errors.push(`there must be exactly one core crate, found ${cores.length}`);
  }

  for (const pkg of members) {
    const layer = layerOf.get(pkg.name);
    if (!LAYERS.includes(layer)) continue;
    for (const dep of pkg.dependencies) {
      const kind = kindName(dep.kind);
      const label = kind === "normal" ? "dependency" : `${kind} dependency`;
      if (memberNames.has(dep.name)) {
        const target = layerOf.get(dep.name);
        if (!MAY_DEPEND_ON[layer].includes(target)) {
          const allowed = MAY_DEPEND_ON[layer].length ? MAY_DEPEND_ON[layer].join(" or ") : "no workspace crate";
          errors.push(
            `${layer} crate "${pkg.name}" has a ${label} on ${target} crate "${dep.name}"; a ${layer} may depend on ${allowed} only (docs/engineering-rules.md)`,
          );
        }
      } else if (layer === "core" && !CORE_OUTSIDE_ALLOW_LIST.includes(dep.name)) {
        errors.push(
          `core crate "${pkg.name}" has a ${label} on "${dep.name}", which is not on the core's allow-list (${CORE_OUTSIDE_ALLOW_LIST.join(", ")})`,
        );
      } else if (layer === "core" && kind === "normal") {
        errors.push(...coreFeatureProblems(pkg.name, dep));
      }
    }
  }
  return errors;
}

// Replaces comments, the contents of string and character literals, and raw strings with blanks, keeping the
// line breaks, so the checks below read only code. Handles nested block comments, raw strings with hashes, byte
// and C string prefixes, and character literals of any code point. A lifetime is kept.
const RAW_STRING_START = /(?<![A-Za-z0-9_])[bc]?r(#*)"/y;
const STRING_START = /(?<![A-Za-z0-9_])[bc]?"/y;
const CHAR_LITERAL = /'(?:\\(?:u\{[0-9a-fA-F_]+\}|x[0-9a-fA-F]{2}|[^\n])|[^\\'\n\r])'/uy;

export function stripRustNonCode(text) {
  let out = "";
  let i = 0;
  const n = text.length;
  const blank = (from, to) => text.slice(from, to).replace(/[^\n]/g, " ");
  const at = (regex, pos) => {
    regex.lastIndex = pos;
    return regex.exec(text);
  };
  while (i < n) {
    const c = text[i];
    const next = text[i + 1];
    let match;
    if (c === "/" && next === "/") {
      const end = text.indexOf("\n", i);
      const stop = end === -1 ? n : end;
      out += blank(i, stop);
      i = stop;
    } else if (c === "/" && next === "*") {
      let depth = 1;
      let j = i + 2;
      while (j < n && depth > 0) {
        if (text[j] === "/" && text[j + 1] === "*") {
          depth += 1;
          j += 2;
        } else if (text[j] === "*" && text[j + 1] === "/") {
          depth -= 1;
          j += 2;
        } else {
          j += 1;
        }
      }
      out += blank(i, j);
      i = j;
    } else if ((match = at(RAW_STRING_START, i))) {
      const closing = `"${match[1]}`;
      const end = text.indexOf(closing, i + match[0].length);
      const stop = end === -1 ? n : end + closing.length;
      out += blank(i, stop);
      i = stop;
    } else if ((match = at(STRING_START, i))) {
      let j = i + match[0].length;
      while (j < n && text[j] !== '"') j += text[j] === "\\" ? 2 : 1;
      const stop = Math.min(j + 1, n);
      out += blank(i, stop);
      i = stop;
    } else if (c === "'" && (match = at(CHAR_LITERAL, i))) {
      out += blank(i, i + match[0].length);
      i += match[0].length;
    } else {
      out += c;
      i += 1;
    }
  }
  return out;
}

// For each character of `code`, the number of open (, [ or { brackets before it. A closing bracket counts as
// closing its own level, so the bracket that ends a group is at the outer depth.
function bracketDepths(code) {
  const depths = new Array(code.length);
  let depth = 0;
  for (let k = 0; k < code.length; k += 1) {
    const ch = code[k];
    if (")]}".includes(ch)) depth = Math.max(0, depth - 1);
    depths[k] = depth;
    if ("([{".includes(ch)) depth += 1;
  }
  return depths;
}

// The first match of `regex` (global) that sits at the crate root, not inside a module, call or block.
function rootMatch(code, regex) {
  const depths = bracketDepths(code);
  for (const match of code.matchAll(regex)) {
    if (depths[match.index] === 0) return match;
  }
  return null;
}

// The text of every attribute, `#[...]` or `#![...]`, with its brackets.
function attributeTexts(code) {
  const texts = [];
  for (const start of code.matchAll(/#!?\[/g)) {
    let depth = 0;
    let k = start.index + start[0].length - 1;
    for (; k < code.length; k += 1) {
      if (code[k] === "[") depth += 1;
      if (code[k] === "]") {
        depth -= 1;
        if (depth === 0) break;
      }
    }
    texts.push(code.slice(start.index, k + 1));
  }
  return texts;
}

// The attributes written directly before position `end` of `code`, nearest first, each as text without spaces, such as `#[cfg(test)]`.
function attributesBefore(code, end) {
  const attributes = [];
  let at = code.slice(0, end).replace(/\s+$/, "").length;
  while (code[at - 1] === "]") {
    let depth = 0;
    let start = at - 1;
    for (; start >= 0; start -= 1) {
      if (code[start] === "]") depth += 1;
      if (code[start] === "[") depth -= 1;
      if (depth === 0) break;
    }
    if (start < 1 || code[start - 1] !== "#") break;
    attributes.push(code.slice(start - 1, at).replace(/\s+/g, ""));
    at = code.slice(0, start - 1).replace(/\s+$/, "").length;
  }
  return attributes;
}

const WORD = "(?<![A-Za-z0-9_])";
const NOT_WORD_AFTER = "(?![A-Za-z0-9_])";
const CORE_ALLOWED_EXTERN_BODY = /^\s*(?:r#)?alloc\s*$/;

// What the core's library source may not do, checked in `code` (already stripped) for one file. Every
// `extern crate` must be `alloc` with no alias, outside #[cfg(test)]. include! and the identifier include in a use
// item are refused, so no renamed include can bring in an unread file. #[path] is refused wherever an attribute
// names the word path, including raw spellings and cfg_attr. macro_rules! is refused, since a macro could build
// any of the above where this check cannot read it.
export function coreSourceProblems(code, file) {
  const problems = [];
  for (const match of code.matchAll(new RegExp(`${WORD}extern\\s+crate\\b([^;]*)(;?)`, "g"))) {
    const [, body, semicolon] = match;
    if (attributesBefore(code, match.index).includes("#[cfg(test)]")) continue;
    if (semicolon !== ";" || !CORE_ALLOWED_EXTERN_BODY.test(body)) {
      const written = body.trim() + (semicolon === ";" ? "" : " (no semicolon)");
      problems.push(
        `${file}: extern crate ${written} is not allowed; the core is built without the standard library, so only extern crate ${CORE_ALLOWED_EXTERN_CRATE} is (outside #[cfg(test)])`,
      );
    }
  }
  for (const match of code.matchAll(new RegExp(`${WORD}use${NOT_WORD_AFTER}[^;]*;`, "g"))) {
    if (new RegExp(`${WORD}(?:r#)?include${NOT_WORD_AFTER}`).test(match[0])) {
      problems.push(`${file}: a use of include is not allowed in the core; it could bring in a file the check does not read`);
    }
  }
  if (new RegExp(`${WORD}(?:r#)?include\\s*!`).test(code)) {
    problems.push(`${file}: include! is not allowed in the core; it could bring in a file the check does not read`);
  }
  for (const attribute of attributeTexts(code)) {
    if (new RegExp(`(?:^|[^A-Za-z0-9_])(?:r#)?path${NOT_WORD_AFTER}`).test(attribute)) {
      problems.push(`${file}: #[path] is not allowed in the core; it could bring in a file the check does not read`);
    }
  }
  if (new RegExp(`${WORD}macro_rules\\s*!`).test(code)) {
    problems.push(`${file}: macro_rules! is not allowed in the core; a macro could build extern crate or include! where this check cannot read it`);
  }
  return problems;
}

// Every .rs file under `dir`, and the problems found on the way: a symbolic link is not followed, because the check
// would not read what it points to.
function rustFilesUnder(dir, problems) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isSymbolicLink()) {
      problems.push(`symbolic link ${full} is not allowed in the core's source; its target would not be checked`);
      return [];
    }
    if (entry.isDirectory()) return rustFilesUnder(full, problems);
    return entry.name.endsWith(".rs") ? [full] : [];
  });
}

// Checks the core crate's library source: no_std at the crate root, and the rules above. Adapters and apps are
// not checked here.
export function checkCoreSource(pkg) {
  const errors = [];
  const lib = pkg.targets.find((target) => target.kind.includes("lib"));
  if (!lib) {
    return [`core crate "${pkg.name}" has no library target to check`];
  }
  const crateDir = path.dirname(pkg.manifest_path);
  const rel = (file) => path.relative(crateDir, file);
  const rootText = stripRustNonCode(readFileSync(lib.src_path, "utf8"));
  if (!rootMatch(rootText, /#!\[\s*no_std\s*\]/g)) {
    errors.push(
      `core crate "${pkg.name}" must be built without the standard library: ${rel(lib.src_path)} needs #![no_std] with no condition, at the crate root`,
    );
  }
  if (rootMatch(rootText, /#!\[\s*cfg\b/g)) {
    errors.push(`core crate "${pkg.name}": ${rel(lib.src_path)} may not be conditional with #![cfg], so the core is always built`);
  }
  const fileProblems = [];
  const files = rustFilesUnder(path.dirname(lib.src_path), fileProblems);
  for (const problem of fileProblems) errors.push(`core crate "${pkg.name}": ${problem}`);
  for (const file of files) {
    const code = stripRustNonCode(readFileSync(file, "utf8"));
    for (const problem of coreSourceProblems(code, rel(file))) {
      errors.push(`core crate "${pkg.name}": ${problem}`);
    }
  }
  return errors;
}

export function checkCrates(manifestPath) {
  const raw = execFileSync("cargo", ["metadata", "--no-deps", "--format-version", "1", "--manifest-path", manifestPath], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
  const metadata = JSON.parse(raw);
  const errors = checkMetadata(metadata, (file) => readFileSync(file, "utf8"));
  const members = metadata.packages.filter((pkg) => metadata.workspace_members.includes(pkg.id));
  for (const pkg of members) {
    if (pkg.metadata?.axoflow?.layer === "core") errors.push(...checkCoreSource(pkg));
  }
  return errors;
}

const invokedDirectly = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const errors = checkCrates(path.join(root, "Cargo.toml"));
  if (errors.length) {
    console.error(errors.join("\n"));
    process.exit(1);
  }
  console.log("ok: workspace crates follow the layer rules");
}
