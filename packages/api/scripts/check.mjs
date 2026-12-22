// Checks the API description and its samples. Run with `npm run check` in packages/api.
import path from "node:path";
import { fileURLToPath } from "node:url";
import { checkPackage } from "./contract.mjs";

const dir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const errors = await checkPackage(dir);

if (errors.length) {
  console.error(errors.join("\n"));
  process.exit(1);
}
console.log("ok: openapi.json and samples/ agree");
