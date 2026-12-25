import type { ToolResult } from "../types.ts";

/** The part of JSON Schema that our tools use. */
export interface Schema {
  type: "object" | "array" | "string" | "number" | "boolean";
  description?: string;
  enum?: string[];
  properties?: Record<string, Schema>;
  required?: string[];
  items?: Schema;
}

export type Validated = { ok: true; value: Record<string, unknown> } | { ok: false; problems: string[] };

/** The first input of every tool. */
export const WHY: Schema = { type: "string", description: "One short sentence: why this step is useful now." };

/** `message` says what went wrong. `hint` says what the AI should do next. */
export function fail(code: string, message: string, hint: string): ToolResult {
  return { ok: false, error: { code, message, hint } };
}

/**
 * Checks input and tidies harmless slips by small models, such as null for an optional field,
 * extra fields, another letter case, or one item where a list was expected.
 * All problems are reported together so the model can fix them in one go.
 */
export function validateInput(schema: Schema, input: unknown): Validated {
  const problems: string[] = [];
  const value = tidy(schema, input ?? {}, "", problems);
  return problems.length ? { ok: false, problems } : { ok: true, value: value as Record<string, unknown> };
}

function tidy(schema: Schema, value: unknown, path: string, problems: string[]): unknown {
  switch (schema.type) {
    case "object": return tidyObject(schema, parseIfJson(value), path, problems);
    case "array": return tidyArray(schema, parseIfJson(value), path, problems);
    case "string": return tidyString(schema, value, path, problems);
    case "boolean":
      if (typeof value === "boolean") return value;
      if (/^\s*(true|false)\s*$/i.test(String(value))) return /true/i.test(String(value));
      problems.push(`${label(path)} must be true or false.`);
      return undefined;
    default:
      if (typeof value !== schema.type) problems.push(`${label(path)} must be a ${schema.type}.`);
      return value;
  }
}

function tidyObject(schema: Schema, value: unknown, path: string, problems: string[]): unknown {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    problems.push(`${label(path)} must be an object.`);
    return undefined;
  }
  const source = value as Record<string, unknown>;
  const result: Record<string, unknown> = {};
  for (const [name, child] of Object.entries(schema.properties ?? {})) {
    const childPath = path ? `${path}.${name}` : name;
    const given = Object.hasOwn(source, name) ? source[name] : undefined;
    if (!isBlank(given)) result[name] = tidy(child, given, childPath, problems);
    else if (schema.required?.includes(name)) problems.push(`${label(childPath)} is missing.`);
  }
  return result;
}

function tidyArray(schema: Schema, value: unknown, path: string, problems: string[]): unknown {
  const list = (Array.isArray(value) ? value : [value]).filter((item) => !isBlank(item));
  const items = schema.items;
  return items ? list.map((item, index) => tidy(items, item, `${path}[${index}]`, problems)) : list;
}

function tidyString(schema: Schema, value: unknown, path: string, problems: string[]): unknown {
  if (typeof value !== "string" && typeof value !== "number") {
    problems.push(`${label(path)} must be text.`);
    return undefined;
  }
  const text = String(value).trim();
  if (!schema.enum) return text;
  const match = schema.enum.find((option) => simplify(option) === simplify(text));
  if (match === undefined) problems.push(`${label(path)} must be one of: ${schema.enum.join(", ")}.`);
  return match;
}

function isBlank(value: unknown): boolean {
  return value === undefined || value === null || (typeof value === "string" && value.trim() === "");
}

/** Some models send a list or an object as text. */
function parseIfJson(value: unknown): unknown {
  if (typeof value !== "string" || !/^\s*[[{]/.test(value)) return value;
  try {
    return JSON.parse(value);
  } catch {
    return value;
  }
}

function simplify(option: string): string {
  return option.toLowerCase().replace(/[\s_-]+/g, "");
}

function label(path: string): string {
  return path ? `"${path}"` : "The input";
}
