// Checks the API description and its samples. Returns a list of problems; an empty list means the contract holds.
// Used by scripts/check.mjs on this package, and by test/ on copies with one thing broken.
import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import Ajv2020 from "ajv/dist/2020.js";
import addFormats from "ajv-formats";
import { Validator } from "@seriousme/openapi-schema-validator";

export const STAGES = [
  "found", "shortlisted", "drafted", "awaiting_approval", "ready", "submitting", "waiting_code",
  "filled", "with_you", "submitted", "confirmed", "needs_you", "saved", "skipped", "failed",
];

// The operations ADR-0026 names, and nothing else.
const EXPECTED_OPERATIONS = {
  "get /api/jobs": "listJobs",
  "post /api/jobs": "createJob",
  "get /api/jobs/{id}": "getApplication",
  "post /api/approvals": "approveJobs",
  "post /api/jobs/{id}/send-back": "sendBackJob",
  "post /api/jobs/{id}/skip": "skipJob",
  "post /api/jobs/{id}/save": "saveJob",
  "post /api/jobs/{id}/pause": "pauseJob",
  "post /api/jobs/{id}/resume": "resumeJob",
  "get /api/events": "streamEvents",
};

const ACTIONS_NEEDING_STAGE_RULES = ["send-back", "skip", "save", "pause", "resume"];
const FORBIDDEN_REQUEST_FIELDS = ["stage", "column", "outcome"];
const ERROR_CODES = ["invalid_request", "not_found", "wrong_stage", "unsupported_media_type", "internal"];
const APPROVAL_CODES = ["brief_changed", "flagged", "not_found", "wrong_stage"];

export async function checkPackage(dir) {
  const errors = [];
  const fail = (file, message) => errors.push(`${file}: ${message}`);

  let spec;
  try {
    spec = JSON.parse(readFileSync(path.join(dir, "openapi.json"), "utf8"));
  } catch (error) {
    return [`openapi.json: cannot be read as JSON: ${error.message}`];
  }

  // 1. The description is valid OpenAPI 3.1.
  const validation = await new Validator().validate(spec);
  if (!validation.valid) {
    const problems = Array.isArray(validation.errors) ? validation.errors : [validation.errors];
    for (const error of problems) {
      const text = typeof error === "string" ? error : `${error.instancePath ?? ""} ${error.message ?? JSON.stringify(error)}`;
      fail("openapi.json", `not valid OpenAPI 3.1: ${text}`);
    }
    return errors;
  }

  const ajv = new Ajv2020({ allErrors: true, strict: false });
  addFormats(ajv);
  const compiled = new Map();
  const validatorFor = (schema) => {
    const key = JSON.stringify(schema);
    if (!compiled.has(key)) compiled.set(key, ajv.compile({ ...schema, components: spec.components }));
    return compiled.get(key);
  };

  const resolve = (node) => {
    let current = node;
    for (let hops = 0; current?.$ref && hops < 20; hops++) {
      current = current.$ref
        .slice(2)
        .split("/")
        .map((part) => part.replace(/~1/g, "/").replace(/~0/g, "~"))
        .reduce((target, part) => target?.[part], spec);
    }
    return current;
  };

  const referenced = new Set();
  const seenOperations = new Set();
  const samplesDir = path.join(dir, "samples");
  const sampleJson = new Map(); // external value -> parsed sample, for the checks below
  const approvalCodes = new Set();
  const errorCodes = new Set();
  let boardFile = null;
  const applicationFiles = [];
  let eventsFile = null;

  // 2. Each operation: exact set, JSON bodies with samples, the statuses it can return.
  for (const [route, operation] of Object.entries(spec.paths ?? {})) {
    for (const method of ["get", "post", "put", "patch", "delete"]) {
      const op = operation[method];
      if (!op) continue;
      const key = `${method} ${route}`;
      const label = `${method.toUpperCase()} ${route}`;
      seenOperations.add(key);
      if (!op.operationId) fail("openapi.json", `${key} has no operationId`);
      if (!op.summary || /\n/.test(op.summary)) fail("openapi.json", `${key} needs a one-line summary`);
      if (EXPECTED_OPERATIONS[key] !== op.operationId) {
        fail("openapi.json", `${key} is not one of the operations ADR-0026 names`);
      }

      if (method === "post" && op.requestBody?.required !== true) {
        fail("openapi.json", `${label} needs a required JSON body`);
      }

      if (op.requestBody) {
        const names = propertyNames(op.requestBody, resolve);
        for (const forbidden of FORBIDDEN_REQUEST_FIELDS) {
          if (names.has(forbidden)) fail("openapi.json", `${label} request body defines "${forbidden}"`);
        }
        for (const [mediaType, content] of Object.entries(op.requestBody.content ?? {})) {
          if (mediaType !== "application/json") fail("openapi.json", `${label} request body must be application/json`);
          checkExamples(label, content, content.schema, mediaType, "request");
        }
      }

      const statuses = Object.keys(op.responses ?? {});
      const needed = ["500"];
      if (method === "post") needed.push("400", "415");
      if (route.includes("{id}")) needed.push("404");
      if (ACTIONS_NEEDING_STAGE_RULES.some((action) => route.endsWith(`/${action}`))) needed.push("409");
      for (const status of needed) {
        if (!statuses.includes(status)) fail("openapi.json", `${label} must list ${status}`);
      }

      for (const [status, rawResponse] of Object.entries(op.responses ?? {})) {
        const response = resolve(rawResponse);
        for (const [mediaType, content] of Object.entries(response?.content ?? {})) {
          const schema = content.schema ? content.schema : undefined;
          if (mediaType === "text/event-stream") {
            checkExamples(label, content, undefined, mediaType, `${status} response`, true);
            continue;
          }
          checkExamples(label, content, schema, mediaType, `${status} response`);
          if (status >= "400" && status < "600") {
            const resolvedSchema = resolve(schema);
            if (resolvedSchema !== spec.components.schemas.Error) {
              fail("openapi.json", `${label} ${status} must use the Error shape`);
            }
          }
        }
      }
    }
  }

  for (const key of Object.keys(EXPECTED_OPERATIONS)) {
    if (!seenOperations.has(key)) fail("openapi.json", `missing operation ${key}`);
  }

  // Every sample that a JSON content slot names, validated against that slot's schema.
  function checkExamples(label, content, schema, mediaType, slot, streamOnly = false) {
    const examples = Object.entries(content.examples ?? {});
    if (examples.length === 0) fail("openapi.json", `${label} ${slot} has no examples`);
    for (const [name, example] of examples) {
      const external = example.externalValue;
      if (typeof external !== "string" || !external.startsWith("samples/") || external.includes("..")) {
        fail("openapi.json", `${label} example "${name}" needs a relative externalValue under samples/`);
        continue;
      }
      const file = path.join(dir, external);
      referenced.add(path.basename(external));
      if (!existsSync(file)) {
        fail("openapi.json", `${label} example "${name}" names ${external}, which does not exist`);
        continue;
      }
      if (streamOnly) continue;
      let value;
      try {
        value = JSON.parse(readFileSync(file, "utf8"));
      } catch (error) {
        fail(external, `is not valid JSON: ${error.message}`);
        continue;
      }
      sampleJson.set(external, value);
      if (mediaType !== "application/json" || !schema) continue;
      const validate = validatorFor(schema);
      if (!validate(value)) {
        for (const error of validate.errors) {
          fail(external, `does not match ${label} (${slot}): ${error.instancePath || "/"} ${error.message}`);
        }
      }
    }
  }

  // 3. Named samples: every sample in the folder is named, and the named ones are used for the checks below.
  const onDisk = existsSync(samplesDir) ? readdirSync(samplesDir) : [];
  for (const file of onDisk) {
    if (!referenced.has(file)) fail(`samples/${file}`, "is not named by openapi.json");
  }

  // Collect the samples by operation.
  const named = (route, method, status) => {
    const response = resolve(spec.paths[route]?.[method]?.responses?.[status]);
    return Object.values(response?.content?.["application/json"]?.examples ?? {}).map((e) => e.externalValue);
  };
  boardFile = spec.paths["/api/jobs"].get.responses["200"].content["application/json"].examples.board.externalValue;
  applicationFiles.push(...Object.values(spec.paths["/api/jobs/{id}"].get.responses["200"].content["application/json"].examples).map((e) => e.externalValue));
  eventsFile = spec.paths["/api/events"].get.responses["200"].content["text/event-stream"].examples.stream.externalValue;
  for (const file of named("/api/approvals", "post", "200")) {
    for (const result of sampleJson.get(file)?.results ?? []) {
      if (result.result === "refused") approvalCodes.add(result.error.code);
    }
  }
  for (const response of Object.values(spec.components.responses)) {
    for (const example of Object.values(response.content?.["application/json"]?.examples ?? {})) {
      const value = sampleJson.get(example.externalValue);
      if (value?.code) errorCodes.add(value.code);
    }
  }
  for (const code of ERROR_CODES) {
    if (!errorCodes.has(code)) fail("openapi.json", `no error sample for code ${code}`);
  }
  for (const code of APPROVAL_CODES) {
    if (!approvalCodes.has(code)) fail("openapi.json", `no approval sample shows ${code}`);
  }

  // 4. Stage coverage on the board, and the application samples match it.
  const board = sampleJson.get(boardFile)?.jobs;
  if (!Array.isArray(board)) {
    fail(boardFile ?? "samples", "the board sample has no jobs");
  } else {
    const stages = new Set(board.map((job) => job.stage));
    for (const stage of STAGES) {
      if (!stages.has(stage)) fail(boardFile, `no job in stage ${stage}`);
    }
    if (!board.some((job) => job.paused)) fail(boardFile, "no paused job");
    if (!board.some((job) => job.flags.length > 0)) fail(boardFile, "no flagged job");
    if (!board.some((job) => job.guided)) fail(boardFile, "no guided job");
    if (!board.some((job) => job.company === null && job.title === null)) fail(boardFile, "no link not yet read");
    if (!board.some((job) => job.stage === "submitted" && job.outcome && job.outcome !== "pending")) {
      fail(boardFile, "no submitted job with an outcome other than pending");
    }
  }

  const byId = new Map((board ?? []).map((job) => [job.id, job]));
  const applications = applicationFiles.map((file) => [file, sampleJson.get(file)]);
  for (const [file, application] of applications) {
    if (!application) continue;
    const boardJob = byId.get(application.job?.id);
    if (!boardJob) fail(file, `job ${application.job?.id} is not on the board sample`);
    else if (JSON.stringify(boardJob) !== JSON.stringify(application.job)) {
      fail(file, `job ${application.job.id} differs from the board sample`);
    }
  }
  const apps = applications.map(([, app]) => app).filter(Boolean);
  const needs = (ok, message) => {
    if (!ok) fail(applicationFiles[0] ?? "samples", message);
  };
  needs(apps.some((a) => a.job.stage === "found" && a.brief === null), "no found application without a brief");
  needs(
    apps.some((a) => a.job.stage === "awaiting_approval" && a.brief && a.job.flags.length === 0 &&
      a.brief.resume?.sections.some((s) => JSON.stringify(s.tailored) !== JSON.stringify(s.original))),
    "no awaiting-approval application with a clean brief and a reordered résumé",
  );
  needs(
    apps.some((a) => a.job.stage === "needs_you" && a.brief?.answers.some((x) => x.required && x.value === null)),
    "no needs_you application with an unanswered required question",
  );
  needs(apps.some((a) => a.job.stage === "with_you" && a.job.guided), "no with_you application for a guided job");
  needs(
    apps.some((a) => a.job.stage === "submitted" && a.proof && a.replies.length > 0),
    "no submitted application with proof and a reply",
  );
  if (apps.length < 5) fail("openapi.json", "needs at least five application samples");

  // 5. The event stream: every event is a job event whose data matches JobChanged.
  const stream = readFileSync(path.join(dir, eventsFile ?? "samples/events.txt"), "utf8");
  const validateChanged = validatorFor(spec.components.schemas.JobChanged);
  let jobEvents = 0;
  let comments = 0;
  for (const block of stream.split(/\n\s*\n/).filter((b) => b.trim())) {
    const lines = block.split("\n");
    if (lines.every((line) => line.startsWith(":"))) {
      comments += 1;
      continue;
    }
    const name = lines.find((line) => line.startsWith("event:"))?.slice(6).trim();
    const data = lines.find((line) => line.startsWith("data:"))?.slice(5).trim();
    if (name !== "job") {
      fail(eventsFile, `event name must be job, found ${name ?? "none"}`);
      continue;
    }
    let payload;
    try {
      payload = JSON.parse(data);
    } catch {
      fail(eventsFile, "an event's data is not JSON");
      continue;
    }
    if (!validateChanged(payload)) fail(eventsFile, `an event's data does not match JobChanged`);
    jobEvents += 1;
  }
  if (jobEvents < 2) fail(eventsFile, "needs at least two job events");
  if (comments < 1) fail(eventsFile, "needs a comment line");

  return errors;
}

// Property names anywhere in a schema reached from this node, following references.
function propertyNames(requestBody, resolve) {
  const found = new Set();
  const seen = new Set();
  const walk = (value) => {
    if (!value || typeof value !== "object" || seen.has(value)) return;
    seen.add(value);
    if (value.$ref) return walk(resolve(value));
    for (const [key, child] of Object.entries(value.properties ?? {})) {
      found.add(key);
      walk(child);
    }
    for (const child of [value.items, ...(value.anyOf ?? []), ...(value.oneOf ?? []), ...(value.allOf ?? [])]) {
      walk(child);
    }
  };
  for (const content of Object.values(requestBody.content ?? {})) walk(content.schema);
  return found;
}
