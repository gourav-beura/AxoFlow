// Checks Cargo.lock against the RustSec advisory database with cargo-deny (see deny.toml).
// It needs the network and cargo-deny on the PATH, so it is its own command and not part of `npm run check`.
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const probe = spawnSync("cargo-deny", ["--version"], { encoding: "utf8" });
if (probe.error || probe.status !== 0) {
  console.error(
    "cargo-deny is not installed, so the advisory check cannot run.\n" +
      "Install it with: brew install cargo-deny\n" +
      "Then run: npm run advisories",
  );
  process.exit(1);
}

const result = spawnSync("cargo-deny", ["--config", path.join(root, "deny.toml"), "check", "advisories"], {
  cwd: root,
  stdio: "inherit",
});
if (result.error) {
  console.error(`cargo-deny could not run: ${result.error.message}`);
  process.exit(1);
}
process.exit(result.status ?? 1);
