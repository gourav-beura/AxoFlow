// Builds dashboard request/response types from packages/api/openapi.json.
const DASHBOARD_SCHEMAS = [
  "FillOffer",
  "FillState",
  "FillReason",
  "FillField",
  "FillSession",
  "Fill",
  "FillRow",
  "FillList",
  "FillControlRequest",
  "FillAnswer",
  "FillAnswersRequest",
  "FillMatchesRequest",
  "FillMatches",
  "TakeOverState",
  "ShareState",
  "ShareRequest",
  "FormRect",
  "FormMenu",
  "FormFileWanted",
  "FormInput",
  "TakeOverRequest",
  "TakeOverResponse",
  "FormInputResponse",
  "RenewRequest",
  "InputEvent",
  "InputRequest",
  "FileRequest",
  "SubmitOutcomeRequest",
  "Stage",
  "Outcome",
  "Flag",
  "Time",
  "Url",
  "Job",
  "JobWriting",
  "Writing",
  "JobMatch",
  "Scoring",
  "JobsResponse",
  "Pull",
  "PullRunning",
  "PullFinished",
  "Salary",
  "Posting",
  "Answer",
  "FactCheck",
  "Review",
  "Resume",
  "Letter",
  "Brief",
  "ApprovalItem",
  "ApprovalRequest",
  "ApprovalError",
  "ApprovedResult",
  "RefusedResult",
  "ApprovalResult",
  "ApprovalResponse",
  "CommentRequest",
  "Reply",
  "HistoryEntry",
  "Proof",
  "Application",
  "Address",
  "Education",
  "Experience",
  "Project",
  "Certification",
  "ProfileDetails",
  "ResumeFile",
  "Profile",
  "ProfileResponse",
  "ResumeReading",
  "ReadResumeRequest",
  "SaveProfileRequest",
  "AnswerQuestion",
  "CountryCode",
  "AnswerReply",
  "AnswerEntry",
  "AnswersResponse",
  "AnswerChange",
  "SaveAnswersRequest",
  "Session",
  "DelegatedSubmit",
  "DelegatedSubmitRequest",
  "AskRequest",
  "AskSnapshotRequest",
  "AskField",
  "AskConfirm",
  "AskResult",
  "DelegatedHold",
  "DelegatedOutcomeRequest",
  "DelegatedOutcomeResult",
  "FinishHandRequest",
  "FinishHandResult",
  "FinishControlRequest",
  "LoginRequest",
  "ResetPasswordRequest",
  "PageName",
  "ErrorName",
  "ReportFrame",
  "PageReport",
  "ErrorReport",
  "ReportRequest",
];

function emit(schema) {
  if (schema === null || typeof schema !== "object") return "unknown";
  if (typeof schema.$ref === "string") {
    return schema.$ref.slice("#/components/schemas/".length);
  }
  if (Array.isArray(schema.anyOf)) {
    return schema.anyOf.map((option) => emit(option)).join(" | ");
  }
  if (Array.isArray(schema.oneOf)) {
    return schema.oneOf.map((option) => emit(option)).join(" | ");
  }
  if (Object.hasOwn(schema, "const")) {
    return JSON.stringify(schema.const);
  }
  if (Array.isArray(schema.enum)) {
    return schema.enum.map((value) => (value === null ? "null" : JSON.stringify(value))).join(" | ");
  }
  const type = schema.type;
  const types = Array.isArray(type) ? type : type === undefined ? [] : [type];
  if (types.length > 1) {
    return types.map((item) => emit({ ...schema, type: item })).join(" | ");
  }
  const only = types[0];
  if (only === "null") return "null";
  if (only === "string") return "string";
  if (only === "boolean") return "boolean";
  if (only === "integer" || only === "number") return "number";
  if (only === "array") {
    const items = schema.items === undefined ? "unknown" : emit(schema.items);
    const needsParen = items.includes("|") && !items.trim().startsWith("{");
    const wrapped = needsParen ? `(${items})` : items;
    return `readonly ${wrapped}[]`;
  }
  if (only === "object" || schema.properties !== undefined) {
    return emitObject(schema);
  }
  return "unknown";
}

function emitObject(schema) {
  const properties = schema.properties ?? {};
  const required = new Set(Array.isArray(schema.required) ? schema.required : []);
  const lines = ["{"];
  for (const key of Object.keys(properties)) {
    const optional = required.has(key) ? "" : "?";
    lines.push(`  ${key}${optional}: ${indentObject(emit(properties[key]))};`);
  }
  lines.push("}");
  return lines.join("\n");
}

function indentObject(emitted) {
  if (!emitted.includes("\n")) return emitted;
  return emitted.replace(/\n/g, "\n  ");
}

export function generateOpenApiTypes(document) {
  const schemas = document.components.schemas;
  const parts = ["// Generated from packages/api/openapi.json. Do not edit by hand.", ""];
  for (const name of DASHBOARD_SCHEMAS) {
    const schema = schemas[name];
    if (schema === undefined) {
      throw new Error(`missing schema ${name}`);
    }
    parts.push(`export type ${name} = ${emit(schema)};`, "");
  }
  return `${parts.join("\n").trim()}\n`;
}
