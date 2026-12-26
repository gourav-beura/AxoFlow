// Tests the try-feed command's messages and its report. No test reaches a job board: each case stops before the
// feed is read (a usage error, a bad criteria file, or no Cargo), and the report test uses fixed rows.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync, mkdirSync, chmodSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { reportLines } from "../scripts/report.ts";

const SCRIPT = fileURLToPath(new URL("../scripts/try-feed.ts", import.meta.url));
const EXAMPLE = fileURLToPath(new URL("../criteria.example.json", import.meta.url));

function run(args, env = process.env, cwd = process.cwd()) {
  const result = spawnSync(process.execPath, [SCRIPT, ...args], { encoding: "utf8", env, cwd });
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

// A scratch folder whose name has a space in it, as a checkout path can.
function scratch() {
  const dir = mkdtempSync(path.join(tmpdir(), "try feed "));
  return { dir, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

test("no arguments, an unknown platform or a platform with no board show the usage", () => {
  for (const args of [[], ["friendly", "acme"], ["lever"]]) {
    const result = run(args);
    assert.equal(result.status, 1, JSON.stringify(args));
    assert.match(result.stderr, /greenhouse\|lever\|ashby\|workday/);
    assert.match(result.stderr, /<host>\/<site>/);
    assert.doesNotMatch(result.stderr, /ENOENT|at .*\.ts:/);
  }
});

test("a criteria file with a number written as text names the setting and its line", () => {
  const scratchDir = scratch();
  try {
    const file = path.join(scratchDir.dir, "criteria.json");
    writeFileSync(
      file,
      JSON.stringify({ criteria: { maxAgeDays: "30" }, profile: { skills: [] } }, null, 2),
    );
    const result = run(["greenhouse", "acme", file]);
    assert.equal(result.status, 1);
    assert.equal(
      result.stderr.trim(),
      `${file}: criteria.maxAgeDays must be a number, but it is the text "30" (line 3).`,
    );
    assert.doesNotMatch(result.stderr, /Error: "|\\"|f64|struct/);
  } finally {
    scratchDir.cleanup();
  }
});

test("a criteria file without a criteria section says the section is missing and names the example", () => {
  const scratchDir = scratch();
  try {
    const file = path.join(scratchDir.dir, "criteria.json");
    writeFileSync(file, JSON.stringify({ profile: { skills: [] } }));
    const result = run(["ashby", "acme", file]);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /has no "criteria" section\. Add it\./);
    assert.match(result.stderr, /packages\/pipeline\/criteria\.example\.json/);
  } finally {
    scratchDir.cleanup();
  }
});

test("a missing file is named, and a relative path is read from the folder the command ran in", () => {
  const scratchDir = scratch();
  try {
    const file = path.join(scratchDir.dir, "absent", "criteria.json");
    mkdirSync(path.dirname(file));
    const absent = run(["lever", "acme", file]);
    assert.equal(absent.status, 1);
    assert.match(absent.stderr, new RegExp(`^${escape(file)} does not exist\\.`));

    const relative = run(["lever", "acme", path.join("absent", "criteria.json")], process.env, scratchDir.dir);
    assert.equal(relative.status, 1);
    assert.match(relative.stderr, /^absent\/criteria\.json does not exist\./);
  } finally {
    scratchDir.cleanup();
  }
});

test("a relative criteria path is read from the folder the command ran in, with real Cargo", () => {
  const scratchDir = scratch();
  try {
    // The file sits in the scratch folder, which is the working folder. A wrong setting in it is named, so the
    // file was found and read, and no job board was contacted.
    writeFileSync(
      path.join(scratchDir.dir, "criteria.json"),
      JSON.stringify({ criteria: { maxAgeDays: "30" }, profile: { skills: [] } }, null, 2),
    );
    const result = run(["greenhouse", "acme", "criteria.json"], process.env, scratchDir.dir);
    assert.equal(result.status, 1, result.stderr);
    assert.equal(
      result.stderr.trim(),
      'criteria.json: criteria.maxAgeDays must be a number, but it is the text "30" (line 3).',
    );
  } finally {
    scratchDir.cleanup();
  }
});

// A stand-in for Cargo, written as a shell script in a folder of its own. It runs in place of the real Cargo, so the
// command's handling of a Cargo run can be tested without compiling or reading a feed.
function fakeCargo(script) {
  const scratchDir = scratch();
  const bin = path.join(scratchDir.dir, "bin");
  mkdirSync(bin);
  writeFileSync(path.join(bin, "cargo"), `#!/bin/sh\n${script}\n`);
  chmodSync(path.join(bin, "cargo"), 0o755);
  return { bin, cleanup: scratchDir.cleanup };
}

test("a Cargo run that succeeds prints the report from its results", () => {
  const cargo = fakeCargo(
    `echo '[{"title":"Backend Engineer","location":"Remote","urlKey":"a","pass":true,"by":"prescore","reason":"ok","score":4.5}]'`,
  );
  try {
    const result = run(["greenhouse", "acme", EXAMPLE], { ...process.env, PATH: cargo.bin });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout.split("\n")[0], "acme: 1 postings, 1 kept");
  } finally {
    cargo.cleanup();
  }
});

test("a Cargo run that fails shows Cargo's own output on stderr and exits non-zero, with no report", () => {
  const cargo = fakeCargo("echo 'error[E0425]: cannot find value `missing` in this scope' >&2\nexit 101");
  try {
    const result = run(["greenhouse", "acme", EXAMPLE], { ...process.env, PATH: cargo.bin });
    assert.notEqual(result.status, 0);
    assert.equal(result.status, 101);
    assert.match(result.stderr, /error\[E0425\]: cannot find value `missing`/);
    assert.equal(result.stdout, "");
  } finally {
    cargo.cleanup();
  }
});

test("without Cargo on the PATH, the message says what to install and where, with no ENOENT", () => {
  const scratchDir = scratch();
  try {
    const empty = path.join(scratchDir.dir, "empty-path");
    mkdirSync(empty);
    const result = run(["greenhouse", "acme", EXAMPLE], { ...process.env, PATH: empty });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /Cargo, which comes with Rust, is needed/);
    assert.match(result.stderr, /https:\/\/rustup\.rs/);
    assert.doesNotMatch(result.stderr, /ENOENT|spawnSync/);
  } finally {
    scratchDir.cleanup();
  }
});

test("the report counts a repeated URL key once, with its last posting, and lists up to twelve kept", () => {
  const rows = [
    { title: "Backend Engineer", location: "Remote", urlKey: "a", pass: true, by: "prescore", reason: "ok", score: 4.5 },
    { title: "Sales", location: null, urlKey: "b", pass: false, by: "filter", reason: "title excluded", score: null },
    { title: "Backend Engineer (again)", location: "Berlin", urlKey: "a", pass: false, by: "filter", reason: "location blocked", score: null },
    { title: "Recruiter", location: "Remote", urlKey: "c", pass: false, by: "filter", reason: "title excluded", score: null },
  ];
  assert.deepEqual(reportLines("acme", rows), [
    "acme: 3 postings, 0 kept",
    "  dropped 2: title excluded   e.g. Sales [no location] | Recruiter [Remote]",
    "  dropped 1: location blocked   e.g. Backend Engineer (again) [Berlin]",
  ]);
});

test("a board name the feed refuses stops the command on stderr with exit 1, and no feed is read", () => {
  const result = run(["greenhouse", "a/b", EXAMPLE]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /^greenhouse board "a\/b" is not valid\. /m);
  assert.doesNotMatch(result.stderr, /ENOENT|panicked|Error: "/);
});

test("a reason with three postings gives two examples, not three", () => {
  const rows = ["One", "Two", "Three"].map((title, index) => ({
    title,
    location: "Remote",
    urlKey: `u${index}`,
    pass: false,
    by: "filter",
    reason: "title excluded",
    score: null,
  }));
  assert.deepEqual(reportLines("acme", rows)[1], "  dropped 3: title excluded   e.g. One [Remote] | Two [Remote]");
});

test("the report keeps at most twelve kept lines, in reverse text order", () => {
  const rows = Array.from({ length: 14 }, (_, index) => ({
    title: `Role ${index}`,
    location: "Remote",
    urlKey: `k${index}`,
    pass: true,
    by: "prescore",
    reason: "ok",
    score: index,
  }));
  const lines = reportLines("acme", rows);
  assert.equal(lines[0], "acme: 14 postings, 14 kept");
  assert.equal(lines.length, 13);
  assert.equal(lines[1], "  kept 9  Role 9  [Remote]");
});

function escape(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
