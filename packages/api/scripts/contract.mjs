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

// The operations ADR-0026 names, ADR-0044's profile routes, ADR-0046's answers routes, ADR-0047's account routes and
// ADR-0049's résumé download, ADR-0057's reports, ADR-0058's score refresh, ADR-0060's apply queue, ADR-0062's filling
// and ADR-0063's Run now, and nothing else.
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
  "get /api/profile": "getProfile",
  "post /api/profile": "saveProfile",
  "post /api/profile/resume": "readResume",
  "get /api/profile/resume": "getResume",
  "get /api/answers": "getAnswers",
  "post /api/answers": "saveAnswers",
  "get /api/session": "getSession",
  "post /api/session": "logIn",
  "post /api/session/end": "logOut",
  "post /api/accounts": "signUp",
  "post /api/password-reset": "resetPassword",
  "post /api/reports": "sendReport",
  "post /api/scores/refresh": "refreshScores",
  "post /api/jobs/{id}/queue": "queueJob",
  "post /api/jobs/{id}/take-back": "takeBackJob",
  "get /api/fills": "listFills",
  "get /api/jobs/{id}/fill": "getFill",
  "post /api/jobs/{id}/fill": "fillAgain",
  "get /api/jobs/{id}/fill/frame": "getFillFrame",
  "post /api/jobs/{id}/fill/control": "controlFill",
  "post /api/jobs/{id}/fill/answers": "fillAnswers",
  "post /api/jobs/{id}/fill/matches": "fillMatches",
  "post /api/jobs/{id}/fill/share": "shareControl",
  "post /api/jobs/{id}/fill/hand-back": "handBack",
  "post /api/jobs/{id}/fill/take-over": "takeOver",
  "post /api/jobs/{id}/fill/renew": "renewControl",
  "post /api/jobs/{id}/fill/input": "sendInput",
  "post /api/jobs/{id}/fill/file": "sendFile",
  "post /api/jobs/{id}/submit-outcome": "submitOutcome",
  "post /api/pull/start": "startSearch",
  "get /api/delegated-submit": "getDelegatedSubmit",
  "post /api/delegated-submit": "setDelegatedSubmit",
  "post /api/jobs/{id}/fill/ask": "startAsk",
  "post /api/jobs/{id}/fill/ask/confirm": "confirmAsk",
  "post /api/jobs/{id}/fill/ask/cancel": "cancelAsk",
  "post /api/jobs/{id}/fill/delegated-outcome": "delegatedOutcome",
  "post /api/jobs/{id}/fill/finish": "finishHand",
  "post /api/jobs/{id}/fill/finish/renew": "finishRenew",
  "post /api/jobs/{id}/fill/finish/input": "finishInput",
};

const ACTIONS_NEEDING_STAGE_RULES = ["send-back", "skip", "save", "pause", "resume"];
const FORBIDDEN_REQUEST_FIELDS = ["stage", "column", "outcome"];
const ERROR_CODES = ["invalid_request", "not_found", "wrong_stage", "unsupported_media_type", "forbidden", "internal",
  "profile_changed", "resume_in_progress", "file_too_large", "resume_unreadable", "parser_unavailable",
  "storage_unavailable",
  "answers_changed", "signed_out", "wrong_login", "too_many_attempts", "email_taken", "first_account_needed",
  "reset_code_invalid", "fill_not_offered", "fill_changed", "control_moved", "take_over_lapsed", "fill_unavailable", "search_not_started"];
// Answered without a session, so they need not list 401 for a missing one.
const PUBLIC_OPERATIONS = ["post /api/session", "post /api/accounts", "post /api/password-reset"];
const APPROVAL_CODES = ["brief_changed", "flagged", "not_found", "wrong_stage"];

// Never throws: a failure the checks did not foresee is reported against the description.
export async function checkPackage(dir) {
  const errors = [];
  try {
    await runChecks(dir, errors);
  } catch (error) {
    errors.push(`openapi.json: the check stopped early (${error.message}); fix the file or sample it names and run it again`);
  }
  return errors;
}

async function runChecks(dir, errors) {
  const fail = (file, message) => errors.push(`${file}: ${message}`);
  const isObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);

  let spec;
  try {
    spec = JSON.parse(readFileSync(path.join(dir, "openapi.json"), "utf8"));
  } catch (error) {
    fail("openapi.json", `cannot be read as JSON: ${error.message}`);
    return;
  }

  // 1. The description is valid OpenAPI 3.1.
  const validation = await new Validator().validate(spec);
  if (!validation.valid) {
    const problems = Array.isArray(validation.errors) ? validation.errors : [validation.errors];
    for (const error of problems) {
      const text = typeof error === "string" ? error : `${error.instancePath ?? ""} ${error.message ?? JSON.stringify(error)}`;
      fail("openapi.json", `not valid OpenAPI 3.1: ${text}`);
    }
    return;
  }

  // Every object in the description rejects fields it does not define, request and response alike.
  checkClosedObjects(spec, (where) =>
    fail("openapi.json", `${where} does not reject undefined fields (additionalProperties must be false)`));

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

  // 2. Each operation: exact set, JSON bodies with samples, the statuses it can return.
  for (const [route, operation] of Object.entries(spec.paths ?? {})) {
    for (const method of ["get", "post", "put", "patch", "delete"]) {
      const op = operation?.[method];
      if (!op) continue;
      const key = `${method} ${route}`;
      const label = `${method.toUpperCase()} ${route}`;
      seenOperations.add(key);
      if (!op.operationId) fail("openapi.json", `${key} has no operationId`);
      if (!op.summary || /\n/.test(op.summary)) fail("openapi.json", `${key} needs a one-line summary`);
      if (EXPECTED_OPERATIONS[key] !== op.operationId) {
        fail("openapi.json", `${key} is not one of the operations ADR-0026, ADR-0044, ADR-0046, ADR-0047, ADR-0049, ADR-0057, ADR-0058, ADR-0060, ADR-0062, ADR-0065 or the missing-answers fill names`);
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
          checkExamples(label, content, content?.schema, mediaType, "request");
        }
      }

      const statuses = Object.keys(op.responses ?? {});
      const needed = ["403", "500"];
      if (method === "post") needed.push("400", "415");
      if (!PUBLIC_OPERATIONS.includes(key)) needed.push("401");
      if (route.includes("{id}")) needed.push("404");
      // The job actions only: /api/profile/resume ends in the same word.
      if (ACTIONS_NEEDING_STAGE_RULES.some((action) => route === `/api/jobs/{id}/${action}`)) needed.push("409");
      for (const status of needed) {
        if (!statuses.includes(status)) fail("openapi.json", `${label} must list ${status}`);
      }

      for (const [status, rawResponse] of Object.entries(op.responses ?? {})) {
        const response = resolve(rawResponse);
        for (const [mediaType, content] of Object.entries(response?.content ?? {})) {
          const schema = content?.schema ? content.schema : undefined;
          // A file answer is the file itself, so there is no JSON sample for it.
          if (mediaType === "application/pdf" || mediaType === "image/jpeg") continue;
          if (mediaType === "text/event-stream") {
            checkExamples(label, content, undefined, mediaType, `${status} response`, true);
            continue;
          }
          checkExamples(label, content, schema, mediaType, `${status} response`);
          if (status >= "400" && status < "600") {
            const resolvedSchema = resolve(schema);
            if (resolvedSchema !== spec.components?.schemas?.Error) {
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
    const examples = Object.entries(content?.examples ?? {});
    if (examples.length === 0) fail("openapi.json", `${label} ${slot} has no examples`);
    for (const [name, example] of examples) {
      const external = example?.externalValue;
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
      if (mediaType !== "application/json") continue;
      if (!schema) {
        fail("openapi.json", `${label} ${slot} has no schema, so its samples are not checked`);
        continue;
      }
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

  // The external value of one named example, or undefined when the description does not name it.
  const exampleFile = (route, method, status, mediaType, name) => {
    const response = resolve(spec.paths?.[route]?.[method]?.responses?.[status]);
    return response?.content?.[mediaType]?.examples?.[name]?.externalValue;
  };
  const namedFiles = (route, method, status) => {
    const response = resolve(spec.paths?.[route]?.[method]?.responses?.[status]);
    return Object.values(response?.content?.["application/json"]?.examples ?? {}).map((e) => e?.externalValue);
  };

  const boardFile = exampleFile("/api/jobs", "get", "200", "application/json", "board");
  if (!boardFile) fail("openapi.json", "GET /api/jobs 200 has no example named board");
  const applicationFiles = namedFiles("/api/jobs/{id}", "get", "200").filter((file) => typeof file === "string");
  const eventsFile = exampleFile("/api/events", "get", "200", "text/event-stream", "stream");
  if (!eventsFile) fail("openapi.json", "GET /api/events 200 has no example named stream");

  // Collect the codes that the approval and error samples show.
  for (const file of namedFiles("/api/approvals", "post", "200")) {
    const results = sampleJson.get(file)?.results;
    if (!Array.isArray(results)) continue;
    for (const result of results) {
      if (result?.result !== "refused") continue;
      if (result.error?.code) approvalCodes.add(result.error.code);
      else fail(file, `refused result for job ${result.jobId ?? "?"} has no error`);
    }
  }
  for (const response of Object.values(spec.components?.responses ?? {})) {
    for (const example of Object.values(resolve(response)?.content?.["application/json"]?.examples ?? {})) {
      const value = sampleJson.get(example?.externalValue);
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
  const boardValue = boardFile ? sampleJson.get(boardFile) : undefined;
  const board = Array.isArray(boardValue?.jobs) ? boardValue.jobs.filter(isObject) : null;
  if (!board) {
    fail(boardFile ?? "openapi.json", "the board sample has no jobs");
  } else {
    const stages = new Set(board.map((job) => job.stage));
    for (const stage of STAGES) {
      if (!stages.has(stage)) fail(boardFile, `no job in stage ${stage}`);
    }
    if (!board.some((job) => job.paused === true)) fail(boardFile, "no paused job");
    if (!board.some((job) => Array.isArray(job.flags) && job.flags.length > 0)) fail(boardFile, "no flagged job");
    if (!board.some((job) => job.guided === true)) fail(boardFile, "no guided job");
    if (!board.some((job) => job.company === null && job.title === null)) fail(boardFile, "no link not yet read");
    if (!board.some((job) => job.stage === "submitted" && job.outcome && job.outcome !== "pending")) {
      fail(boardFile, "no submitted job with an outcome other than pending");
    }
  }

  const byId = new Map((board ?? []).map((job) => [job.id, job]));
  const applications = applicationFiles.map((file) => [file, sampleJson.get(file)]);
  for (const [file, application] of applications) {
    if (!isObject(application)) continue;
    if (!isObject(application.job)) {
      fail(file, "has no job");
      continue;
    }
    const boardJob = byId.get(application.job.id);
    if (!boardJob) fail(file, `job ${application.job.id} is not on the board sample`);
    else if (JSON.stringify(boardJob) !== JSON.stringify(application.job)) {
      fail(file, `job ${application.job.id} differs from the board sample`);
    }
  }
  const apps = applications.map(([, app]) => app).filter(isObject);
  // A predicate that trips over a malformed sample counts as not met; the schema check has already named that sample.
  const met = (predicate) => {
    try {
      return Boolean(predicate());
    } catch {
      return false;
    }
  };
  // Each rule is met by an application in its stage. When none meets it, the failure names each sample in that stage,
  // so the file that needs the fix is the one reported. With no sample in the stage, the failure names the description.
  const needs = (stage, predicate, message) => {
    const inStage = applications.filter(([, app]) => met(() => app.job.stage === stage));
    if (inStage.length === 0) {
      fail("openapi.json", `${message}: no application sample is in stage ${stage}`);
      return;
    }
    if (inStage.some(([, app]) => met(() => predicate(app)))) return;
    for (const [file] of inStage) fail(file, message);
  };
  needs("found", (a) => a.brief === null, "no found application without a brief");
  needs(
    "awaiting_approval",
    (a) => a.brief && a.job.flags.length === 0 &&
      a.brief.resume.sections.some((s) => JSON.stringify(s.tailored) !== JSON.stringify(s.original)),
    "no awaiting-approval application with a clean brief and a reordered résumé",
  );
  needs(
    "needs_you",
    (a) => a.brief.answers.some((x) => x.required && x.value === null),
    "no needs_you application with an unanswered required question",
  );
  needs("with_you", (a) => a.job.guided === true, "no with_you application for a guided job");
  needs("submitted", (a) => a.proof && a.replies.length > 0, "no submitted application with proof and a reply");
  if (apps.length < 5) fail("openapi.json", "needs at least five application samples");

  // 5. The event stream: every event is a job event whose data matches JobChanged.
  const changedSchema = spec.components?.schemas?.JobChanged;
  if (!changedSchema) fail("openapi.json", "has no JobChanged schema");
  if (eventsFile && !existsSync(path.join(dir, eventsFile))) {
    fail(eventsFile, "does not exist");
  } else if (eventsFile && changedSchema) {
    const stream = readFileSync(path.join(dir, eventsFile), "utf8");
    const validateChanged = validatorFor(changedSchema);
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
  }
}

// Calls report(where) for every object schema that does not set additionalProperties to false. A schema is an
// object schema when it says so, has properties, or is empty (an empty schema accepts any object, stage included).
// Only schema positions are walked: a response's description or a parameter is not a schema.
const SCHEMA_ANNOTATIONS = ["description", "title", "examples", "$comment", "default", "deprecated"];
function checkClosedObjects(spec, report) {
  const visitSchema = (schema, where) => {
    if (!isPlainObject(schema)) return;
    const types = [].concat(schema.type ?? []);
    const isEmpty = Object.keys(schema).every((key) => SCHEMA_ANNOTATIONS.includes(key));
    const isObjectSchema = types.includes("object") || isPlainObject(schema.properties) || isEmpty;
    if (isObjectSchema && schema.additionalProperties !== false) report(where);
    if (isPlainObject(schema.properties)) {
      for (const [name, child] of Object.entries(schema.properties)) visitSchema(child, `${where}/properties/${name}`);
    }
    if (isPlainObject(schema.additionalProperties)) visitSchema(schema.additionalProperties, `${where}/additionalProperties`);
    if (isPlainObject(schema.items)) visitSchema(schema.items, `${where}/items`);
    for (const key of ["allOf", "anyOf", "oneOf"]) {
      (Array.isArray(schema[key]) ? schema[key] : []).forEach((child, index) => visitSchema(child, `${where}/${key}/${index}`));
    }
  };
  const visit = (value, where) => {
    if (Array.isArray(value)) {
      value.forEach((child, index) => visit(child, `${where}/${index}`));
      return;
    }
    if (!isPlainObject(value)) return;
    for (const [key, child] of Object.entries(value)) {
      if (key === "examples") continue;
      if (key === "schema") visitSchema(child, `${where}/schema`);
      else if (key === "schemas" && where === "/components") {
        for (const [name, schema] of Object.entries(child ?? {})) visitSchema(schema, `/components/schemas/${name}`);
      } else visit(child, `${where}/${key}`);
    }
  };
  visit(spec, "");
}

const isPlainObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);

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
  for (const content of Object.values(requestBody.content ?? {})) walk(content?.schema);
  return found;
}
