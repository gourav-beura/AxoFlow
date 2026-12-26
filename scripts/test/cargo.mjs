// Builds a small throwaway Cargo workspace for the gate's tests. It uses the repo's real shared lints
// from the root Cargo.toml, so the tests prove the actual configuration.
import { readFileSync } from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { writeFiles } from "./temp.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

export function realRootManifest() {
  return readFileSync(path.join(REPO, "Cargo.toml"), "utf8");
}

export function realClippyToml() {
  return readFileSync(path.join(REPO, "packages", "pipeline", "clippy.toml"), "utf8");
}

// Writes a workspace with one probe crate. `clippyToml` is optional.
export function writeProbe(dir, { source, clippyToml }) {
  const root = realRootManifest().replace(/members = \[[^\]]*\]/, 'members = ["probe"]');
  const files = {
    "Cargo.toml": root,
    "probe/Cargo.toml": '[package]\nname = "probe"\nversion = "0.0.0"\nedition = "2024"\n\n[lints]\nworkspace = true\n',
    "probe/src/lib.rs": source,
  };
  if (clippyToml !== undefined) files["probe/clippy.toml"] = clippyToml;
  writeFiles(dir, files);
  return path.join(dir, "Cargo.toml");
}

// Runs `cargo <command> --manifest-path <manifest> [-- <lintArgs>]` inside the probe's own folder and
// target folder, so it never waits on the repo's build. Returns the status and the output; never throws.
export function runCargo(command, manifest, lintArgs = []) {
  const dir = path.dirname(manifest);
  const args = [...command, "--manifest-path", manifest, ...(lintArgs.length ? ["--", ...lintArgs] : [])];
  const result = spawnSync("cargo", args, {
    cwd: dir,
    encoding: "utf8",
    env: { ...process.env, CARGO_TARGET_DIR: path.join(dir, "target") },
  });
  return { ok: result.status === 0, output: `${result.stdout ?? ""}${result.stderr ?? ""}` };
}
