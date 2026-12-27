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

// JSON Schema requires the names in `required` to be unique, and a strict validator refuses the contract otherwise.
test("no schema requires a name twice", () => {
  const walk = (value, at) => {
    if (value === null || typeof value !== "object") return;
    if (Array.isArray(value.required)) assert.deepEqual(value.required, [...new Set(value.required)], at);
    for (const [key, inner] of Object.entries(value)) walk(inner, `${at}/${key}`);
  };
  walk(readJson(path.join(packageDir, "openapi.json")), "#");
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

for (const schema of ["CreateJobRequest", "EmptyRequest", "Job"]) {
  test(`a schema that accepts undefined fields fails: ${schema}`, () =>
    withCopy(async (dir) => {
      const spec = readJson(path.join(dir, "openapi.json"));
      delete spec.components.schemas[schema].additionalProperties;
      writeJson(path.join(dir, "openapi.json"), spec);
      assertFails(await checkPackage(dir), "openapi.json");
    }));
}

test("a board job without flags fails with a message that names the file", () =>
  withCopy(async (dir) => {
    const file = path.join(dir, "samples", "jobs.json");
    const board = readJson(file);
    delete board.jobs[0].flags;
    writeJson(file, board);
    assertFails(await checkPackage(dir), "jobs.json");
  }));

test("an application sample without brief answers fails with a message that names the file", () =>
  withCopy(async (dir) => {
    const file = path.join(dir, "samples", "application-needs-you.json");
    const application = readJson(file);
    delete application.brief.answers;
    writeJson(file, application);
    assertFails(await checkPackage(dir), "application-needs-you.json");
  }));

test("an application sample without a job fails with a message that names the file", () =>
  withCopy(async (dir) => {
    const file = path.join(dir, "samples", "application-found.json");
    const application = readJson(file);
    delete application.job;
    writeJson(file, application);
    assertFails(await checkPackage(dir), "application-found.json");
  }));

test("a refused approval result without an error fails with a message that names the file", () =>
  withCopy(async (dir) => {
    const file = path.join(dir, "samples", "approvals-refusals.json");
    const response = readJson(file);
    for (const result of response.results ?? []) delete result.error;
    writeJson(file, response);
    assertFails(await checkPackage(dir), "approvals-refusals.json");
  }));

test("a missing events sample fails with a message that names the file", () =>
  withCopy(async (dir) => {
    unlinkSync(path.join(dir, "samples", "events.txt"));
    assertFails(await checkPackage(dir), "events.txt");
  }));

test("a renamed board example fails with a message that names the file", () =>
  withCopy(async (dir) => {
    const spec = readJson(path.join(dir, "openapi.json"));
    const examples = spec.paths["/api/jobs"].get.responses["200"].content["application/json"].examples;
    examples.boardRenamed = examples.board;
    delete examples.board;
    writeJson(path.join(dir, "openapi.json"), spec);
    assertFails(await checkPackage(dir), "openapi.json");
  }));

test("a missing GET /api/events operation fails with a message that names the file", () =>
  withCopy(async (dir) => {
    const spec = readJson(path.join(dir, "openapi.json"));
    delete spec.paths["/api/events"];
    writeJson(path.join(dir, "openapi.json"), spec);
    assertFails(await checkPackage(dir), "openapi.json");
  }));

test("an error code of the profile routes with no sample fails", () =>
  withCopy(async (dir) => {
    writeJson(path.join(dir, "samples", "error-parser-unavailable.json"), { code: "internal", message: "Something." });
    assertFails(await checkPackage(dir), "openapi.json");
  }));

test("an answered required question fails on the needs_you sample, not the first application", () =>
  withCopy(async (dir) => {
    const file = path.join(dir, "samples", "application-needs-you.json");
    const application = readJson(file);
    for (const answer of application.brief.answers) {
      if (answer.required && answer.value === null) answer.value = "Yes";
    }
    writeJson(file, application);
    const errors = await checkPackage(dir);
    assertFails(errors, "application-needs-you.json");
    assert.ok(!errors.some((error) => error.includes("application-found.json")), errors.join("\n"));
  }));

test("a submitted application without replies fails on the submitted sample, not the first application", () =>
  withCopy(async (dir) => {
    const file = path.join(dir, "samples", "application-submitted.json");
    const application = readJson(file);
    application.replies = [];
    writeJson(file, application);
    const errors = await checkPackage(dir);
    assertFails(errors, "application-submitted.json");
    assert.ok(!errors.some((error) => error.includes("application-found.json")), errors.join("\n"));
  }));

test("a POST request without a schema fails with a message that names the file", () =>
  withCopy(async (dir) => {
    const spec = readJson(path.join(dir, "openapi.json"));
    delete spec.paths["/api/jobs"].post.requestBody.content["application/json"].schema;
    writeJson(path.join(dir, "openapi.json"), spec);
    assertFails(await checkPackage(dir), "openapi.json");
  }));

test("an empty schema that accepts a stage fails", () =>
  withCopy(async (dir) => {
    const spec = readJson(path.join(dir, "openapi.json"));
    spec.components.schemas.EmptyRequest = {};
    writeJson(path.join(dir, "openapi.json"), spec);
    assertFails(await checkPackage(dir), "openapi.json");
  }));

test("an operation without a 403 response fails with a message that names the file", () =>
  withCopy(async (dir) => {
    const spec = readJson(path.join(dir, "openapi.json"));
    delete spec.paths["/api/jobs"].get.responses["403"];
    writeJson(path.join(dir, "openapi.json"), spec);
    assertFails(await checkPackage(dir), "openapi.json");
  }));

test("a 403 that is not the Error shape fails with a message that names the file", () =>
  withCopy(async (dir) => {
    const spec = readJson(path.join(dir, "openapi.json"));
    spec.components.responses.Forbidden.content["application/json"].schema = { type: "string" };
    writeJson(path.join(dir, "openapi.json"), spec);
    assertFails(await checkPackage(dir), "openapi.json");
  }));

test("a forbidden sample that is not the forbidden code fails with a message that names the file", () =>
  withCopy(async (dir) => {
    writeJson(path.join(dir, "samples", "error-forbidden.json"), { code: "not_found", message: "No job has this id." });
    assertFails(await checkPackage(dir), "openapi.json");
  }));

test("a missing answers operation fails with a message that names the file", () =>
  withCopy(async (dir) => {
    const spec = readJson(path.join(dir, "openapi.json"));
    delete spec.paths["/api/answers"].post;
    writeJson(path.join(dir, "openapi.json"), spec);
    assertFails(await checkPackage(dir), "openapi.json");
  }));

test("a reply that is declined and holds values fails", () =>
  withCopy(async (dir) => {
    const file = path.join(dir, "samples", "answers.json");
    const response = readJson(file);
    response.answers[0].reply = { state: "declined", values: ["yes"] };
    writeJson(file, response);
    assertFails(await checkPackage(dir), "answers.json");
  }));

test("an operation that needs a session and lists no 401 fails", () =>
  withCopy(async (dir) => {
    const spec = readJson(path.join(dir, "openapi.json"));
    delete spec.paths["/api/profile"].get.responses["401"];
    writeJson(path.join(dir, "openapi.json"), spec);
    assertFails(await checkPackage(dir), "openapi.json");
  }));

test("a missing account operation fails", () =>
  withCopy(async (dir) => {
    const spec = readJson(path.join(dir, "openapi.json"));
    delete spec.paths["/api/password-reset"];
    writeJson(path.join(dir, "openapi.json"), spec);
    assertFails(await checkPackage(dir), "openapi.json");
  }));

test("a missing résumé download operation fails", () =>
  withCopy(async (dir) => {
    const spec = readJson(path.join(dir, "openapi.json"));
    delete spec.paths["/api/profile/resume"].get;
    writeJson(path.join(dir, "openapi.json"), spec);
    assertFails(await checkPackage(dir), "openapi.json");
  }));

test("a storage_unavailable sample with another code fails", () =>
  withCopy(async (dir) => {
    writeJson(path.join(dir, "samples", "error-storage-unavailable.json"), { code: "internal", message: "Something." });
    assertFails(await checkPackage(dir), "storage_unavailable");
  }));

test("a missing POST /api/reports operation fails", () =>
  withCopy(async (dir) => {
    const spec = readJson(path.join(dir, "openapi.json"));
    delete spec.paths["/api/reports"];
    writeJson(path.join(dir, "openapi.json"), spec);
    assertFails(await checkPackage(dir), "openapi.json");
  }));

test("a missing POST /api/pull/start operation fails", () =>
  withCopy(async (dir) => {
    const spec = readJson(path.join(dir, "openapi.json"));
    delete spec.paths["/api/pull/start"];
    writeJson(path.join(dir, "openapi.json"), spec);
    assertFails(await checkPackage(dir), "openapi.json");
  }));

test("a Run now answer whose sample has another code fails", () =>
  withCopy(async (dir) => {
    const file = path.join(dir, "samples", "error-search-not-started.json");
    writeJson(file, { code: "internal", message: "A search can't be started right now." });
    assertFails(await checkPackage(dir), "search_not_started");
  }));

test("an error report with a message or a frame with a folder fails", () =>
  withCopy(async (dir) => {
    const file = path.join(dir, "samples", "request-report-error.json");
    const report = readJson(file);
    writeJson(file, { ...report, message: "ada@example.com" });
    assertFails(await checkPackage(dir), "request-report-error.json");
    writeJson(file, { ...report, frames: [{ file: "a/b.js", line: 1, position: 1 }] });
    assertFails(await checkPackage(dir), "request-report-error.json");
  }));

// Apply queue: every job says where it stands, and no other word is allowed.
test("a job with no applyQueue, or an unknown one, fails", () =>
  withCopy(async (dir) => {
    const file = path.join(dir, "samples", "job-queued.json");
    const job = readJson(file);
    delete job.applyQueue;
    writeJson(file, job);
    assertFails(await checkPackage(dir), "job-queued.json");
    writeJson(file, { ...job, applyQueue: "applying" });
    assertFails(await checkPackage(dir), "job-queued.json");
  }));
