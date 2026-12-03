// {{paramName}} reference scanning and literal substitution. Never evaluates text.
//
// Scope rules:
// - `source` records and `param` configs are data, never interpolated.
// - A transform `template` string uses `{{field.path}}` tokens for record
//   fields, so it is excluded from param interpolation. Params wired into the
//   transform node by an edge are available to its template tokens by name.
import type { Json, PipeNode, RuntimeParams } from "./types.js";
import { assignKey, isPlainObject } from "./json.js";

const PARAM_NAME_PATTERN = "[A-Za-z_][A-Za-z0-9_]*";

export function isParamName(name: unknown): name is string {
  return typeof name === "string" && new RegExp("^" + PARAM_NAME_PATTERN + "$").test(name);
}

/** Returns the param name when `text` is exactly one `{{name}}` token. */
export function wholeParamRef(text: string): string | null {
  const match = new RegExp("^\\{\\{\\s*(" + PARAM_NAME_PATTERN + ")\\s*\\}\\}$").exec(text);
  return match ? (match[1] as string) : null;
}

function collectRefsInto(value: unknown, found: Set<string>): void {
  if (typeof value === "string") {
    const tokens = new RegExp("\\{\\{\\s*(" + PARAM_NAME_PATTERN + ")\\s*\\}\\}", "g");
    for (const match of value.matchAll(tokens)) found.add(match[1] as string);
  } else if (Array.isArray(value)) {
    for (const item of value) collectRefsInto(item, found);
  } else if (isPlainObject(value)) {
    for (const key of Object.keys(value)) collectRefsInto(value[key], found);
  }
}

/** Every `{{name}}` token in nested string values, sorted and unique. */
export function collectParamRefs(config: unknown): string[] {
  const found = new Set<string>();
  collectRefsInto(config, found);
  return [...found].sort();
}

function interpolateString(text: string, values: RuntimeParams): Json {
  const whole = wholeParamRef(text);
  if (whole !== null) {
    return Object.prototype.hasOwnProperty.call(values, whole) ? (values[whole] as Json) : text;
  }
  const tokens = new RegExp("\\{\\{\\s*(" + PARAM_NAME_PATTERN + ")\\s*\\}\\}", "g");
  return text.replace(tokens, (token: string, name: string) =>
    Object.prototype.hasOwnProperty.call(values, name) ? String(values[name]) : token,
  );
}

/**
 * Replaces param references in nested string values. A string that is exactly
 * one token keeps the param's typed value; embedded tokens get its string form.
 * Object keys are never rewritten.
 */
export function resolveParamRefs(config: Json, values: RuntimeParams): Json {
  if (typeof config === "string") return interpolateString(config, values);
  if (Array.isArray(config)) return config.map((item) => resolveParamRefs(item, values));
  if (isPlainObject(config)) {
    const out: { [key: string]: Json } = {};
    for (const key of Object.keys(config)) {
      assignKey(out, key, resolveParamRefs(config[key] as Json, values));
    }
    return out;
  }
  return config;
}

/** The interpolation-eligible part of a node config, with exclusions applied. */
function interpolableConfig(node: PipeNode): unknown {
  if (node.kind === "source" || node.kind === "param") return null;
  if (node.kind === "transform" && isPlainObject(node.config) && Array.isArray(node.config.operations)) {
    return {
      ...node.config,
      operations: node.config.operations.map((op: unknown) => {
        if (!isPlainObject(op) || op.op !== "template") return op;
        const rest: { [key: string]: unknown } = {};
        for (const key of Object.keys(op)) if (key !== "template") assignKey(rest, key, op[key]);
        return rest;
      }),
    };
  }
  return node.config;
}

/** Param names referenced by a node config, honoring the scope rules above. */
export function nodeParamRefs(node: PipeNode): string[] {
  return collectParamRefs(interpolableConfig(node));
}

/** Returns the node config with param references resolved, honoring the scope rules above. */
export function resolveNodeConfig(node: PipeNode, values: RuntimeParams): Json {
  const config = node.config as unknown as Json;
  if (node.kind === "source" || node.kind === "param") return config;
  if (node.kind === "transform" && isPlainObject(config) && Array.isArray(config.operations)) {
    const out: { [key: string]: Json } = {};
    for (const key of Object.keys(config)) {
      if (key !== "operations") assignKey(out, key, resolveParamRefs(config[key] as Json, values));
    }
    assignKey(
      out,
      "operations",
      config.operations.map((op) => {
        if (!isPlainObject(op) || op.op !== "template") return resolveParamRefs(op, values);
        const resolved: { [key: string]: Json } = {};
        for (const key of Object.keys(op)) {
          const item = op[key] as Json;
          assignKey(resolved, key, key === "template" ? item : resolveParamRefs(item, values));
        }
        return resolved;
      }),
    );
    return out;
  }
  return resolveParamRefs(config, values);
}
