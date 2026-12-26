// Checks a JSON body, read from standard input, against one named schema of openapi.json. The backend's tests run it
// on the bodies they get back. Usage: node scripts/validate-response.mjs <SchemaName> < body.json
// Exit 0 when the body matches; 1 with the problems on standard error when it does not; 2 for a bad call.
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import Ajv2020 from "ajv/dist/2020.js";
import addFormats from "ajv-formats";

const dir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const [name, extra] = process.argv.slice(2);
if (!name || extra !== undefined) {
  console.error("usage: node scripts/validate-response.mjs <SchemaName> < body.json");
  process.exit(2);
}
const spec = JSON.parse(readFileSync(path.join(dir, "openapi.json"), "utf8"));
if (!spec.components?.schemas?.[name]) {
  console.error(`openapi.json has no schema named ${name}`);
  process.exit(2);
}

const chunks = [];
for await (const chunk of process.stdin) chunks.push(chunk);
let body;
try {
  body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
} catch {
  console.error("the body is not JSON");
  process.exit(1);
}

// The root carries the components, so the references in the schema resolve against this document.
const ajv = new Ajv2020({ allErrors: true, strict: false });
addFormats(ajv);
const validate = ajv.compile({ components: spec.components, $ref: `#/components/schemas/${name}` });
if (validate(body)) {
  process.exit(0);
}
for (const error of validate.errors ?? []) {
  console.error(`${error.instancePath || "/"} ${error.message}`);
}
process.exit(1);
