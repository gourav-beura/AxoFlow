// Checks a value against a named schema in packages/api/openapi.json.

export type OpenApiDocument = {
  components: {
    schemas: { readonly [name: string]: unknown };
  };
};

let parseCalls = 0;

export function schemaParseCalls(): number {
  return parseCalls;
}

function isRecord(value: unknown): value is { readonly [key: string]: unknown } {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function schemaByRef(document: OpenApiDocument, ref: string): unknown {
  const prefix = "#/components/schemas/";
  if (!ref.startsWith(prefix)) {
    throw new Error(`unsupported $ref ${ref}`);
  }
  const name = ref.slice(prefix.length);
  const schema = document.components.schemas[name];
  if (schema === undefined) {
    throw new Error(`unknown schema ${name}`);
  }
  return schema;
}

function typeNames(schema: { readonly [key: string]: unknown }): readonly string[] {
  const type = schema.type;
  if (typeof type === "string") return [type];
  if (Array.isArray(type) && type.every((item) => typeof item === "string")) return type;
  return [];
}

function jsonType(value: unknown): string {
  if (value === null) return "null";
  if (Array.isArray(value)) return "array";
  if (Number.isInteger(value)) return "integer";
  return typeof value;
}

function checkPattern(value: string, pattern: string, path: string, errors: string[]): void {
  if (!new RegExp(pattern).test(value)) {
    errors.push(`${path}: does not match ${pattern}`);
  }
}

function validate(value: unknown, schema: unknown, document: OpenApiDocument, path: string, errors: string[]): void {
  if (!isRecord(schema)) {
    errors.push(`${path}: invalid schema`);
    return;
  }
  if (typeof schema.$ref === "string") {
    validate(value, schemaByRef(document, schema.$ref), document, path, errors);
    return;
  }
  if (Array.isArray(schema.anyOf)) {
    for (const option of schema.anyOf) {
      const nested: string[] = [];
      validate(value, option, document, path, nested);
      if (nested.length === 0) return;
    }
    errors.push(`${path}: matches none of anyOf`);
    return;
  }
  if (Array.isArray(schema.oneOf)) {
    let matched = 0;
    for (const option of schema.oneOf) {
      const nested: string[] = [];
      validate(value, option, document, path, nested);
      if (nested.length === 0) matched += 1;
    }
    if (matched !== 1) errors.push(`${path}: matches ${String(matched)} of oneOf`);
    return;
  }
  if (Object.hasOwn(schema, "const") && value !== schema.const) {
    errors.push(`${path}: expected the contract value`);
    return;
  }
  if (Array.isArray(schema.enum) && !schema.enum.includes(value)) {
    errors.push(`${path}: expected one of the contract enum values`);
    return;
  }
  const types = typeNames(schema);
  if (types.length > 0 && !types.includes(jsonType(value)) && !(types.includes("number") && typeof value === "number")) {
    errors.push(`${path}: expected ${types.join(" or ")}, got ${jsonType(value)}`);
    return;
  }
  if (value === null) return;
  if (typeof value === "string") {
    // Lengths count Unicode characters, as JSON Schema and the server do: an emoji is one, not two.
    const length = Array.from(value).length;
    if (typeof schema.minLength === "number" && length < schema.minLength) {
      errors.push(`${path}: shorter than minLength ${String(schema.minLength)}`);
    }
    if (typeof schema.maxLength === "number" && length > schema.maxLength) {
      errors.push(`${path}: longer than maxLength ${String(schema.maxLength)}`);
    }
    if (typeof schema.pattern === "string") checkPattern(value, schema.pattern, path, errors);
    return;
  }
  if (typeof value === "number") {
    if (typeof schema.minimum === "number" && value < schema.minimum) {
      errors.push(`${path}: below minimum ${String(schema.minimum)}`);
    }
    if (typeof schema.maximum === "number" && value > schema.maximum) {
      errors.push(`${path}: above maximum ${String(schema.maximum)}`);
    }
    return;
  }
  if (Array.isArray(value)) {
    if (typeof schema.minItems === "number" && value.length < schema.minItems) {
      errors.push(`${path}: fewer than minItems ${String(schema.minItems)}`);
    }
    if (typeof schema.maxItems === "number" && value.length > schema.maxItems) {
      errors.push(`${path}: more than maxItems ${String(schema.maxItems)}`);
    }
    if (schema.uniqueItems === true && new Set(value).size !== value.length) {
      errors.push(`${path}: items are not unique`);
    }
    if (schema.items !== undefined) {
      value.forEach((item, index) => {
        validate(item, schema.items, document, `${path}[${String(index)}]`, errors);
      });
    }
    return;
  }
  if (!isRecord(value)) return;
  const required = schema.required;
  if (Array.isArray(required)) {
    for (const key of required) {
      if (typeof key === "string" && !Object.hasOwn(value, key)) {
        errors.push(`${path}: missing ${key}`);
      }
    }
  }
  const properties = schema.properties;
  const known = isRecord(properties) ? Object.keys(properties) : [];
  if (schema.additionalProperties === false) {
    for (const key of Object.keys(value)) {
      if (!known.includes(key)) errors.push(`${path}: unexpected field ${key}`);
    }
  }
  if (isRecord(properties)) {
    for (const key of known) {
      if (Object.hasOwn(value, key)) {
        validate(value[key], properties[key], document, `${path}.${key}`, errors);
      }
    }
  }
}

export function parseAgainstSchema(value: unknown, schemaName: string, document: OpenApiDocument): unknown {
  parseCalls += 1;
  const schema = document.components.schemas[schemaName];
  if (schema === undefined) {
    throw new Error(`unknown schema ${schemaName}`);
  }
  const errors: string[] = [];
  validate(value, schema, document, schemaName, errors);
  if (errors.length > 0) {
    throw new Error(errors.join("\n"));
  }
  return value;
}
