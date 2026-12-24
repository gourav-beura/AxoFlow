// The API description. Every answer from the backend is checked against it before the dashboard reads it.
import openapi from "../../../../packages/api/openapi.json" with { type: "json" };
import type { OpenApiDocument } from "./schema.ts";

export const contract: OpenApiDocument = openapi;
