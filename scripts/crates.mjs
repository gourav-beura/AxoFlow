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
      }
    }
  }
  return errors;
}

// Replaces comments, the contents of string and character literals, and raw strings with blanks, keeping the
// line breaks, so the checks below read only code. Nested block comments are handled. A lifetime is kept.
export function stripRustNonCode(text) {
  let out = "";
  let i = 0;
  const n = text.length;
  const blank = (from, to) => text.slice(from, to).replace(/[^\n]/g, " ");
  while (i < n) {
    const c = text[i];
    const next = text[i + 1];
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
    } else if ((c === "r" || (c === "b" && next === "r")) && !/[A-Za-z0-9_]/.test(text[i - 1] ?? "")) {
      const start = c === "b" ? i + 1 : i;
      const opening = text.slice(start).match(/^r(#*)"/);
      if (!opening) {
        out += c;
        i += 1;
        continue;
      }
      const closing = `"${opening[1]}`;
      const end = text.indexOf(closing, start + opening[0].length);
      const stop = end === -1 ? n : end + closing.length;
      out += `""${blank(i, stop).slice(2)}`;
      i = stop;
    } else if (c === '"' || (c === "b" && next === '"')) {
      let j = i + (c === "b" ? 2 : 1);
      while (j < n && text[j] !== '"') j += text[j] === "\\" ? 2 : 1;
      out += `""${blank(i, j + 1).slice(2)}`;
      i = j + 1;
    } else if (c === "'" && next === "\\") {
      const end = text.indexOf("'", i + 3);
      const stop = end === -1 ? n : end + 1;
      out += `''${blank(i, stop).slice(2)}`;
      i = stop;
    } else if (c === "'" && text[i + 2] === "'") {
      out += `' '`;
      i += 3;
    } else {
      out += c;
      i += 1;
    }
  }
  return out;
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

// What the core's library source may not do, checked in `code` (already stripped) for one file.
export function coreSourceProblems(code, file) {
  const problems = [];
  for (const match of code.matchAll(/\bextern\s+crate\s+(?:r#)?([A-Za-z_][A-Za-z0-9_]*)(\s+as\s+([A-Za-z_][A-Za-z0-9_]*))?\s*;/g)) {
    const [, name, , alias] = match;
    const testOnly = attributesBefore(code, match.index).includes("#[cfg(test)]");
    if (testOnly) continue;
    if (name !== CORE_ALLOWED_EXTERN_CRATE || alias !== undefined) {
      const written = alias === undefined ? name : `${name} as ${alias}`;
      problems.push(
        `${file}: extern crate ${written} is not allowed; the core is built without the standard library, so only extern crate ${CORE_ALLOWED_EXTERN_CRATE} is (outside #[cfg(test)])`,
      );
    }
  }
  if (/\binclude\s*!/.test(code)) {
    problems.push(`${file}: include! is not allowed in the core; it could bring in a file the check does not read`);
  }
  if (/#\s*!?\s*\[\s*path\b/.test(code) || /#\s*!?\s*\[\s*cfg_attr\s*\([^\]]*\bpath\s*=/.test(code)) {
    problems.push(`${file}: #[path] is not allowed in the core; it could bring in a file the check does not read`);
  }
  return problems;
}

function rustFilesUnder(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return rustFilesUnder(full);
    return entry.name.endsWith(".rs") ? [full] : [];
  });
}

// Checks the core crate's library source: no_std at the crate root, and the extern crate, include! and #[path]
// rules above. Adapters and apps are not checked here.
export function checkCoreSource(pkg) {
  const errors = [];
  const lib = pkg.targets.find((target) => target.kind.includes("lib"));
  if (!lib) {
    return [`core crate "${pkg.name}" has no library target to check`];
  }
  const crateDir = path.dirname(pkg.manifest_path);
  const rel = (file) => path.relative(crateDir, file);
  const rootText = stripRustNonCode(readFileSync(lib.src_path, "utf8"));
  if (!/^\s*#!\[\s*no_std\s*\]/m.test(rootText)) {
    errors.push(
      `core crate "${pkg.name}" must be built without the standard library: ${rel(lib.src_path)} needs #![no_std] with no condition`,
    );
  }
  for (const file of rustFilesUnder(path.dirname(lib.src_path))) {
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
