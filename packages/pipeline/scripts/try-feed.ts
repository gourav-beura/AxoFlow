// Runs the screen over a public company feed, to see what your criteria keep and drop.
// Usage: node packages/pipeline/scripts/try-feed.ts greenhouse|lever|ashby|workday <board> [criteria.json]
// The feed is read and screened by the Rust adapter `packages/feeds` (its example `try-feed`), run through Cargo.
// This script only starts it and prints the report. It needs Cargo (https://rustup.rs).
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { reportLines, type Row } from "./report.ts";

const PLATFORMS = ["greenhouse", "lever", "ashby", "workday"];
const [platform, board, file = fileURLToPath(new URL("../criteria.example.json", import.meta.url))] = process.argv.slice(2);
if (!platform || !board || !PLATFORMS.includes(platform)) {
  console.error(
    "usage: try-feed.ts greenhouse|lever|ashby|workday <board> [criteria.json]\n" +
      "  A Workday board is written <host>/<site>, for example acme.wd5.myworkdayjobs.com/Careers.",
  );
  process.exit(1);
}

const manifest = fileURLToPath(new URL("../../../Cargo.toml", import.meta.url));
const result = spawnSync(
  "cargo",
  ["run", "--quiet", "--locked", "--manifest-path", manifest, "-p", "axoflow-feeds", "--example", "try-feed", "--", platform, board, file],
  { encoding: "utf8", maxBuffer: 256 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"] },
);

if (result.error) {
  if ((result.error as NodeJS.ErrnoException).code === "ENOENT") {
    console.error(
      "Cargo, which comes with Rust, is needed to read and screen a feed, and was not found on the PATH.\n" +
        "Install Rust from https://rustup.rs, then run this command again.",
    );
  } else {
    console.error(`Cargo could not be started: ${result.error.message}`);
  }
  process.exit(1);
}

// The example's messages on stderr are already plain. Cargo's own output (a compile error) is shown as it is.
if (result.stderr) process.stderr.write(result.stderr);
if (result.status !== 0) process.exit(result.status ?? 1);

const rows: Row[] = JSON.parse(result.stdout);
for (const line of reportLines(board, rows)) console.log(line);
