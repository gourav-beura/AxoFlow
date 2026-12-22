// Checks the Cargo workspace against docs/engineering-rules.md: each crate's layer, the shared lints,
// the direction of dependencies between crates and the core's outside dependencies.
// Reads dependencies from `cargo metadata`, so renamed, optional, dev, build and platform ones are seen.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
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
export const CORE_OUTSIDE_ALLOW_LIST = ["regex", "serde", "serde_json", "unicode-normalization", "url"];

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

export function checkCrates(manifestPath) {
  const raw = execFileSync("cargo", ["metadata", "--no-deps", "--format-version", "1", "--manifest-path", manifestPath], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
  return checkMetadata(JSON.parse(raw), (file) => readFileSync(file, "utf8"));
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
