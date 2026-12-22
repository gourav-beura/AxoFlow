// Each test breaks one thing in a copy of the package and expects the check to fail on it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { checkPackage } from "../scripts/contract.mjs";

const packageDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function copy() {
  const dir = mkdtempSync(path.join(tmpdir(), "axoflow-api-"));
  cpSync(path.join(packageDir, "openapi.json"), path.join(dir, "openapi.json"));
  cpSync(path.join(packageDir, "samples"), path.join(dir, "samples"), { recursive: true });
  return dir;
}

const readJson = (file) => JSON.parse(readFileSync(file, "utf8"));
const writeJson = (file, value) => writeFileSync(file, JSON.stringify(value, null, 2));

function withCopy(run) {
  const dir = copy();
  return Promise.resolve(run(dir)).finally(() => rmSync(dir, { recursive: true, force: true }));
}

function assertFails(errors, file) {
  assert.ok(errors.length > 0, "expected the check to fail");
  assert.ok(errors.some((error) => error.includes(file)), `expected an error naming ${file}, got:\n${errors.join("\n")}`);
}

test("the real description and samples pass", async () => {
  assert.deepEqual(await checkPackage(packageDir), []);
});

test("an invalid description fails", () =>
  withCopy(async (dir) => {
    const spec = readJson(path.join(dir, "openapi.json"));
    spec.openapi = "2.0";
    delete spec.info;
    writeJson(path.join(dir, "openapi.json"), spec);
    assertFails(await checkPackage(dir), "openapi.json");
  }));

test("a sample missing a required field fails", () =>
  withCopy(async (dir) => {
    const file = path.join(dir, "samples", "jobs.json");
    const board = readJson(file);
    delete board.jobs[0].stage;
    writeJson(file, board);
    assertFails(await checkPackage(dir), "jobs.json");
  }));

test("a sample with an undefined field fails", () =>
  withCopy(async (dir) => {
    const file = path.join(dir, "samples", "jobs.json");
    const board = readJson(file);
    board.jobs[0].column = "Found";
    writeJson(file, board);
    assertFails(await checkPackage(dir), "jobs.json");
  }));

test("a sample with an unknown stage fails", () =>
  withCopy(async (dir) => {
    const file = path.join(dir, "samples", "jobs.json");
    const board = readJson(file);
    board.jobs[0].stage = "archived";
    writeJson(file, board);
    assertFails(await checkPackage(dir), "jobs.json");
  }));

test("a malformed time fails", () =>
  withCopy(async (dir) => {
    const file = path.join(dir, "samples", "jobs.json");
    const board = readJson(file);
    board.jobs[0].foundAt = "2026-12-18 09:14";
    writeJson(file, board);
    assertFails(await checkPackage(dir), "jobs.json");
  }));

test("a link that is not http or https fails", () =>
  withCopy(async (dir) => {
    const file = path.join(dir, "samples", "request-create-job.json");
    writeJson(file, { url: "javascript:alert(1)" });
    assertFails(await checkPackage(dir), "request-create-job.json");
  }));

test("a missing sample file fails", () =>
  withCopy(async (dir) => {
    unlinkSync(path.join(dir, "samples", "job-skipped.json"));
    assertFails(await checkPackage(dir), "job-skipped.json");
  }));

test("a sample file that nothing names fails", () =>
  withCopy(async (dir) => {
    writeJson(path.join(dir, "samples", "orphan.json"), { jobs: [] });
    assertFails(await checkPackage(dir), "orphan.json");
  }));

test("a request body with a stage fails", () =>
  withCopy(async (dir) => {
    const spec = readJson(path.join(dir, "openapi.json"));
    spec.components.schemas.CreateJobRequest.properties.stage = { type: "string" };
    writeJson(path.join(dir, "openapi.json"), spec);
    assertFails(await checkPackage(dir), "openapi.json");
  }));
