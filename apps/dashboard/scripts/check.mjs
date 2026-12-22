// Dashboard checks: the four-folder layout, no JavaScript in src, the type check (tsc) and the lint run
// (ESLint with eslint.config.js). With no source yet it says so and exits 0.
// The optional argument is a project folder; the tests pass temporary copies of the app.
import { existsSync, readdirSync, realpathSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { ESLint } from "eslint";

const require = createRequire(import.meta.url);
const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
// The real path: ESLint reports real paths, and on macOS the temp folder is a link (/var is /private/var).
const projectDir = realpathSync(path.resolve(process.argv[2] ?? appDir));
// Tools resolve some paths from the working directory, so the check runs from the project folder.
process.chdir(projectDir);
const srcDir = path.join(projectDir, "src");
const FOLDERS = new Set(["app", "features", "components", "api"]);
const TYPED = /\.(ts|tsx)$/;
const SCRIPTED = /\.(js|jsx|mjs|cjs)$/;

function listFiles(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    return entry.isDirectory() ? listFiles(full) : [full];
  });
}

const files = existsSync(srcDir) ? listFiles(srcDir) : [];
if (files.length === 0) {
  console.log("ok: no dashboard source to check yet (src/ is missing or empty)");
  process.exit(0);
}

const problems = [];
const rel = (file) => path.relative(projectDir, file);

for (const file of files) {
  if (SCRIPTED.test(file)) problems.push(`${rel(file)}: JavaScript is not allowed in src/; use .ts or .tsx`);
}
for (const entry of readdirSync(srcDir, { withFileTypes: true })) {
  if (entry.isFile()) {
    problems.push(`src/${entry.name}: files may not sit directly in src/; use the folders app, features, components or api`);
  } else if (!FOLDERS.has(entry.name)) {
    problems.push(`src/${entry.name}/: not one of the four folders (app, features, components, api)`);
  }
}

if (problems.length) {
  console.error(problems.join("\n"));
  process.exit(1);
}

let failed = false;
const hasTyped = files.some((file) => TYPED.test(file));

if (hasTyped) {
  const tsc = require.resolve("typescript/lib/tsc.js");
  const result = spawnSync(process.execPath, [tsc, "-p", path.join(projectDir, "tsconfig.json")], {
    cwd: projectDir,
    stdio: "inherit",
  });
  if (result.status !== 0) failed = true;
}

const eslint = new ESLint({ cwd: projectDir });
const results = await eslint.lintFiles(["src"]);
const formatter = await eslint.loadFormatter("stylish");
const report = formatter.format(results);
if (report.trim()) console.log(report);
if (results.some((result) => result.errorCount > 0)) failed = true;

if (failed) {
  console.error("dashboard check failed");
  process.exit(1);
}
console.log("ok: dashboard source checks pass");
