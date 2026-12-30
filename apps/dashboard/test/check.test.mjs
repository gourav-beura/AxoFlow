// Tests for the dashboard check. Each one builds a temporary copy of the app's configuration with its own
// src/ folder, runs scripts/check.mjs on it and reads the result. The folders are removed afterwards.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

const APP = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const CHECK = path.join(APP, "scripts", "check.mjs");
// The repo's node_modules, where the workspace installs the tools (the app itself has none).
const MODULES = path.resolve(APP, "..", "..", "node_modules");

function withProject(files, fn) {
  // The space in the name checks that nothing breaks on a path with a space.
  const dir = mkdtempSync(path.join(os.tmpdir(), "dashboard check "));
  try {
    cpSync(path.join(APP, "tsconfig.json"), path.join(dir, "tsconfig.json"));
    cpSync(path.join(APP, "eslint.config.js"), path.join(dir, "eslint.config.js"));
    writeFileSync(path.join(dir, "package.json"), '{ "type": "module" }\n');
    symlinkSync(MODULES, path.join(dir, "node_modules"), "dir");
    for (const [relative, text] of Object.entries(files)) {
      const file = path.join(dir, relative);
      mkdirSync(path.dirname(file), { recursive: true });
      writeFileSync(file, text);
    }
    return fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** Checker output can be colored when FORCE_COLOR is set, which splits `error TS2322`. */
const plain = (text) => text.replace(/\u001b\[[0-9;]*m/g, "");

function runCheck(dir, env = process.env) {
  const result = spawnSync(process.execPath, [CHECK, dir], { encoding: "utf8", env });
  return { status: result.status, output: plain(`${result.stdout}${result.stderr}`) };
}

const GOOD = {
  "src/api/client.ts": 'export async function fetchStatus(): Promise<number> {\n  const response = await fetch("/api/status");\n  return response.status;\n}\n',
  "src/components/label.ts": "export function label(value: string): string {\n  return value.trim();\n}\n",
  "src/features/board/board.ts":
    'import { fetchStatus } from "../../api/client";\nimport { label } from "../../components/label";\n\nexport async function boardTitle(): Promise<string> {\n  await fetchStatus();\n  return label(" Board ");\n}\n',
  "src/features/jobs/jobs.ts": 'import { label } from "../../components/label";\n\nexport const jobsTitle = label(" Jobs ");\n',
  "src/app/main.ts": 'import { boardTitle } from "../features/board/board";\n\nvoid boardTitle();\n',
};

// Runs the check on a project with one extra or changed file, and expects a failure that matches.
function expectFailure(extra, pattern) {
  withProject({ ...GOOD, ...extra }, (dir) => {
    const result = runCheck(dir);
    assert.notEqual(result.status, 0, result.output);
    assert.match(result.output, pattern);
  });
}

test("with no source folder the check says so and exits 0", () => {
  withProject({}, (dir) => {
    const result = runCheck(dir);
    assert.equal(result.status, 0, result.output);
    assert.match(result.output, /no dashboard source to check/);
  });
});

test("with an empty src folder the check says so and exits 0", () => {
  withProject({}, (dir) => {
    mkdirSync(path.join(dir, "src"));
    const result = runCheck(dir);
    assert.equal(result.status, 0, result.output);
    assert.match(result.output, /no dashboard source to check/);
  });
});

test("a correct set of files in all four folders passes", () => {
  withProject(GOOD, (dir) => {
    const result = runCheck(dir);
    assert.equal(result.status, 0, result.output);
    assert.match(result.output, /dashboard source checks pass/);
  });
});

test("a type error fails", () => {
  expectFailure({ "src/components/bad.ts": 'export const count: number = "three";\n' }, /error TS2322/);
});

test("an any fails the lint", () => {
  expectFailure({ "src/components/bad.ts": "export function read(value: any): string {\n  return value;\n}\n" }, /no-explicit-any/);
});

test("an unawaited promise fails the lint", () => {
  expectFailure(
    { "src/components/bad.ts": "async function load(): Promise<number> {\n  return 1;\n}\n\nexport function start(): void {\n  load();\n}\n" },
    /no-floating-promises/,
  );
});

test("an indexed value used without a check fails the type check", () => {
  expectFailure({ "src/components/bad.ts": "export function first(values: string[]): string {\n  return values[0];\n}\n" }, /error TS2322/);
});

test("a type error still fails when FORCE_COLOR colors the checker output", () => {
  withProject({ ...GOOD, "src/components/bad.ts": 'export const count: number = "three";\n' }, (dir) => {
    const env = { ...process.env, FORCE_COLOR: "1" };
    delete env.NO_COLOR;
    const result = runCheck(dir, env);
    assert.notEqual(result.status, 0, result.output);
    assert.match(result.output, /error TS2322/);
  });
});

test("a feature that imports another feature fails", () => {
  expectFailure(
    { "src/features/jobs/jobs.ts": 'import { boardTitle } from "../board/board";\n\nexport const jobsTitle = boardTitle;\n' },
    /boundaries\/dependencies/,
  );
});

test("a component that imports the api folder fails", () => {
  expectFailure({ "src/components/bad.ts": 'import { fetchStatus } from "../api/client";\n\nexport const status = fetchStatus;\n' }, /boundaries\/dependencies/);
});

test("an api file that imports a feature fails", () => {
  expectFailure({ "src/api/bad.ts": 'import { boardTitle } from "../features/board/board";\n\nexport const title = boardTitle;\n' }, /boundaries\/dependencies/);
});

test("a feature that imports app fails", () => {
  expectFailure({ "src/features/jobs/bad.ts": 'import { main } from "../../app/main";\n\nexport const m = main;\n' }, /boundaries\/dependencies/);
});

test("fetch outside src/api fails", () => {
  expectFailure({ "src/components/bad.ts": 'export const load = (): Promise<Response> => fetch("/api/jobs");\n' }, /no-restricted-globals/);
});

test("a file directly in src, outside the four folders, fails", () => {
  expectFailure({ "src/stray.ts": "export const stray = 1;\n" }, /files may not sit directly in src/);
});

test("a folder in src that is not one of the four fails", () => {
  expectFailure({ "src/utils/format.ts": "export const format = 1;\n" }, /not one of the four folders/);
});

test("a JavaScript file in src fails", () => {
  expectFailure({ "src/components/old.js": "export const old = 1;\n" }, /JavaScript is not allowed in src/);
});

test("a lint exception that is no longer needed fails", () => {
  expectFailure(
    { "src/components/bad.ts": "// eslint-disable-next-line @typescript-eslint/no-explicit-any\nexport const fine = 1;\n" },
    /Unused eslint-disable directive/,
  );
});

test("window, globalThis and self reached network calls outside src/api fail", () => {
  expectFailure({ "src/components/bad.ts": 'export const load = (): Promise<Response> => window.fetch("/api/jobs");\n' }, /no-restricted-properties/);
  expectFailure({ "src/components/bad.ts": 'export const load = (): Promise<Response> => globalThis.fetch("/api/jobs");\n' }, /no-restricted-properties/);
  expectFailure({ "src/components/bad.ts": 'export const load = (): Promise<Response> => self["fetch"]("/api/jobs");\n' }, /no-restricted-properties/);
  expectFailure({ "src/features/jobs/bad.ts": 'export const socket = new window.WebSocket("wss://example.test");\n' }, /no-restricted-properties/);
});

test("a file directly in src/features, outside any feature folder, fails", () => {
  expectFailure({ "src/features/x.ts": "export const x = 1;\n" }, /boundaries\/no-unknown-files/);
});

test("a component that imports the app folder fails", () => {
  expectFailure({ "src/components/bad.ts": 'import { main } from "../app/main";\n\nexport const m = main;\n' }, /boundaries\/dependencies/);
});

test("a component that imports a feature fails", () => {
  expectFailure({ "src/components/bad.ts": 'import { boardTitle } from "../features/board/board";\n\nexport const t = boardTitle;\n' }, /boundaries\/dependencies/);
});

test("an api file that imports the app folder fails", () => {
  expectFailure({ "src/api/bad.ts": 'import { main } from "../app/main";\n\nexport const m = main;\n' }, /boundaries\/dependencies/);
});

test("an api file that imports a component fails", () => {
  expectFailure({ "src/api/bad.ts": 'import { label } from "../components/label";\n\nexport const l = label;\n' }, /boundaries\/dependencies/);
});

test("a .mts or .cts file in src fails, even with an explicit any, and the message does not call it JavaScript", () => {
  expectFailure({ "src/components/b.mts": "export function read(value: any): string {\n  return value;\n}\n" }, /\.mts and \.cts files are not checked/);
  expectFailure({ "src/components/b.cts": "export const c = 1;\n" }, /\.mts and \.cts files are not checked/);
  withProject({ ...GOOD, "src/components/b.mts": "export const c = 1;\n" }, (dir) => {
    const result = runCheck(dir);
    assert.notEqual(result.status, 0, result.output);
    assert.doesNotMatch(result.output, /JavaScript/);
  });
});

test("a file in src that imports a file outside src fails, so the outside file cannot hold a network call or an any", () => {
  expectFailure(
    { "lib/o.ts": "export const o = 1;\n", "src/components/b.ts": 'import { o } from "../../lib/o";\n\nexport const b = o;\n' },
    /no-unknown-dependencies/,
  );
  expectFailure(
    { "lib/net.ts": "export const load = (): Promise<Response> => fetch(\"/api/jobs\");\n", "src/components/b.ts": 'import { load } from "../../lib/net";\n\nexport const b = load;\n' },
    /no-unknown-dependencies/,
  );
});

test("a file in src that imports a file of the app, outside the four folders, fails", () => {
  expectFailure({ "lib/o.ts": "export const o = 1;\n", "src/app/main.ts": 'import { o } from "../../lib/o";\n\nvoid o;\n' }, /no-unknown-dependencies/);
});

test("a dist folder inside src is linted like any other folder", () => {
  expectFailure({ "src/components/dist/x.ts": "export const load = () => fetch(\"/api/jobs\");\n" }, /no-restricted-globals/);
});

test("src with only a stylesheet says there is no source and exits 0", () => {
  withProject({ "src/app/app.css": "body { margin: 0; }\n" }, (dir) => {
    const result = runCheck(dir);
    assert.equal(result.status, 0, result.output);
    assert.doesNotMatch(result.output, /AllFilesIgnoredError|node_modules/);
    assert.match(result.output, /no dashboard source to check/);
  });
});

test("a .DS_Store left by Finder in an otherwise empty src exits 0", () => {
  withProject({ "src/.DS_Store": "" }, (dir) => {
    const result = runCheck(dir);
    assert.equal(result.status, 0, result.output);
    assert.match(result.output, /no dashboard source to check/);
  });
});

test("a .DS_Store or .gitkeep beside a correct set of files does not fail the check", () => {
  withProject({ ...GOOD, "src/.DS_Store": "", "src/app/.gitkeep": "" }, (dir) => {
    const result = runCheck(dir);
    assert.equal(result.status, 0, result.output);
    assert.match(result.output, /dashboard source checks pass/);
  });
});

// An import from a file in src to a local script outside the four folders fails, whatever the script's extension.
for (const ext of ["ts", "tsx", "mts", "cts", "js", "jsx", "mjs", "cjs"]) {
  test(`a file in src that imports a .${ext} file outside src fails`, () => {
    expectFailure(
      { [`lib/o.${ext}`]: "export const o = 1;\n", "src/components/b.ts": `import { o } from "../../lib/o.${ext}";\n\nexport const b = o;\n` },
      /boundaries\/no-unknown-dependencies/,
    );
  });
}

test("a file in src that imports a JavaScript file with a .d.ts beside it, outside src, fails", () => {
  expectFailure(
    {
      "lib/o.js": "export const o = 1;\n",
      "lib/o.d.ts": "export declare const o: number;\n",
      "src/components/b.ts": 'import { o } from "../../lib/o";\n\nexport const b = o;\n',
    },
    /boundaries\/no-unknown-dependencies/,
  );
});

test("a file in src that re-exports from a .mts file outside src fails", () => {
  expectFailure(
    { "lib/o.mts": "export const o = 1;\n", "src/components/b.ts": 'export { o } from "../../lib/o.mts";\n' },
    /boundaries\/no-unknown-dependencies/,
  );
});

test("a file in src that loads a .mts file outside src with import() fails", () => {
  expectFailure(
    { "lib/o.mts": "export const o = 1;\n", "src/components/b.ts": 'export const load = (): Promise<unknown> => import("../../lib/o.mts");\n' },
    /boundaries\/no-unknown-dependencies/,
  );
});

test("a file in src that imports a .mts file outside src without its extension fails", () => {
  expectFailure(
    { "lib/o.mts": "export const o = 1;\n", "src/components/b.ts": 'import { o } from "../../lib/o";\n\nexport const b = o;\n' },
    /boundaries\/no-unknown-dependencies/,
  );
});

test("a file in src that imports a type from a .mts file outside src fails, since a type-only import is still an import", () => {
  expectFailure(
    { "lib/o.mts": "export type O = number;\n", "src/components/b.ts": 'import type { O } from "../../lib/o.mts";\n\nexport const b: O = 1;\n' },
    /boundaries\/no-unknown-dependencies/,
  );
});

test("a file in src that re-exports everything from a .mts file outside src fails", () => {
  expectFailure(
    { "lib/o.mts": "export const o = 1;\n", "src/components/b.ts": 'export * from "../../lib/o.mts";\n' },
    /boundaries\/no-unknown-dependencies/,
  );
});
