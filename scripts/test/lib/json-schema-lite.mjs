// A small JSON Schema (2020-12) validator for test fixtures, covering the keywords vendored harness
// schemas use: type, enum, const, properties, required, additionalProperties, items, prefixItems,
// minItems, maxItems, pattern, minimum, maximum, exclusiveMinimum, anyOf, allOf, $ref (local
// "#/$defs/..." only). Annotation keywords are ignored. RoboRepo has no runtime dependencies, so
// tests carry this instead of a validator package. Returns a list of "<path>: <problem>" strings.

export function validateJsonSchema(schema, value) {
  const errors = [];
  check(schema, value, "$", schema, errors);
  return errors;
}

function typeOf(value) {
  if (value === null) return "null";
  if (Array.isArray(value)) return "array";
  if (typeof value === "number") return Number.isInteger(value) ? "integer" : "number";
  return typeof value;
}

function typeMatches(expected, value) {
  const actual = typeOf(value);
  return expected === actual || (expected === "number" && actual === "integer");
}

function resolve(root, ref) {
  if (!ref.startsWith("#/")) throw new Error(`unsupported $ref ${ref}`);
  return ref.slice(2).split("/").reduce((node, key) => node?.[key.replace(/~1/g, "/").replace(/~0/g, "~")], root);
}

function check(schema, value, at, root, errors) {
  if (schema === true || schema === undefined) return;
  if (schema === false) {
    errors.push(`${at}: not allowed`);
    return;
  }
  if (schema.$ref) check(resolve(root, schema.$ref), value, at, root, errors);
  if (schema.type) {
    const types = Array.isArray(schema.type) ? schema.type : [schema.type];
    if (!types.some((type) => typeMatches(type, value))) {
      errors.push(`${at}: expected ${types.join("|")}, got ${typeOf(value)}`);
      return;
    }
  }
  if (schema.enum && !schema.enum.some((item) => JSON.stringify(item) === JSON.stringify(value))) errors.push(`${at}: not one of ${JSON.stringify(schema.enum)}`);
  if (Object.hasOwn(schema, "const") && JSON.stringify(schema.const) !== JSON.stringify(value)) errors.push(`${at}: expected ${JSON.stringify(schema.const)}`);
  if (typeof value === "string" && schema.pattern && !new RegExp(schema.pattern, "u").test(value)) errors.push(`${at}: does not match ${schema.pattern}`);
  if (typeof value === "number") {
    if (schema.minimum !== undefined && value < schema.minimum) errors.push(`${at}: below ${schema.minimum}`);
    if (schema.maximum !== undefined && value > schema.maximum) errors.push(`${at}: above ${schema.maximum}`);
    if (schema.exclusiveMinimum !== undefined && value <= schema.exclusiveMinimum) errors.push(`${at}: not above ${schema.exclusiveMinimum}`);
  }
  if (Array.isArray(value)) {
    if (schema.minItems !== undefined && value.length < schema.minItems) errors.push(`${at}: fewer than ${schema.minItems} items`);
    if (schema.maxItems !== undefined && value.length > schema.maxItems) errors.push(`${at}: more than ${schema.maxItems} items`);
    const prefix = schema.prefixItems ?? [];
    value.forEach((item, i) => {
      if (i < prefix.length) check(prefix[i], item, `${at}[${i}]`, root, errors);
      else if (schema.items !== undefined) check(schema.items, item, `${at}[${i}]`, root, errors);
    });
  }
  if (value && typeof value === "object" && !Array.isArray(value)) {
    for (const key of schema.required ?? []) if (!Object.hasOwn(value, key)) errors.push(`${at}: missing ${key}`);
    for (const [key, item] of Object.entries(value)) {
      if (schema.properties && Object.hasOwn(schema.properties, key)) check(schema.properties[key], item, `${at}.${key}`, root, errors);
      else if (schema.additionalProperties !== undefined) check(schema.additionalProperties, item, `${at}.${key}`, root, errors);
    }
  }
  if (schema.allOf) for (const sub of schema.allOf) check(sub, value, at, root, errors);
  if (schema.anyOf) {
    const results = schema.anyOf.map((sub) => {
      const found = [];
      check(sub, value, at, root, found);
      return found;
    });
    if (!results.some((found) => found.length === 0)) errors.push(`${at}: matches none of anyOf (${results.map((found) => found[0]).join("; ")})`);
  }
}
