// Structural config schemas for the nine node kinds.
//
// `checkNodeConfig(node, allowRefs)` returns null when valid, otherwise a
// message naming the failing field. The validator calls it with
// `allowRefs = true`, so a whole `{{param}}` token may stand in for any scalar
// it cannot know yet. The runner calls it again with `allowRefs = false` on the
// interpolated config, so every value is checked before an operator runs.
import { AGG_KINDS, MATH_OPS, PARAM_TYPES, PREDICATE_OPS, TRANSFORM_OP_NAMES } from "./types.js";
import type { PipeNode } from "./types.js";
import { isPlainObject } from "./json.js";
import { isParamName, wholeParamRef } from "./interpolate.js";

const MAX_MATH_DEPTH = 32;

type CfgCheck = string | null;

function cfgIsRef(value: unknown, allowRefs: boolean): boolean {
  return allowRefs && typeof value === "string" && wholeParamRef(value) !== null;
}

function cfgPath(value: unknown, field: string): CfgCheck {
  return typeof value === "string" && value.length > 0 ? null : field + " must be a non-empty field path string";
}

function cfgString(value: unknown, field: string): CfgCheck {
  return typeof value === "string" ? null : field + " must be a string";
}

function cfgOneOf(value: unknown, options: readonly string[], field: string, allowRefs: boolean): CfgCheck {
  if (typeof value === "string" && options.includes(value)) return null;
  if (cfgIsRef(value, allowRefs)) return null;
  return field + " must be one of " + options.join(", ");
}

function cfgPathList(value: unknown, field: string): CfgCheck {
  if (!Array.isArray(value)) return field + " must be an array of field paths";
  for (let i = 0; i < value.length; i++) {
    const problem = cfgPath(value[i], field + "[" + i + "]");
    if (problem) return problem;
  }
  return null;
}

function cfgParam(config: { [key: string]: unknown }): CfgCheck {
  if (!isParamName(config.name)) return "config.name must be an identifier (letters, digits, _; not starting with a digit)";
  const type = config.type;
  if (typeof type !== "string" || !(PARAM_TYPES as readonly string[]).includes(type)) {
    return "config.type must be one of " + PARAM_TYPES.join(", ");
  }
  const matches = (v: unknown): boolean =>
    typeof v === type && (type !== "number" || Number.isFinite(v as number));
  if (!matches(config.default)) return "config.default must be a " + (type === "number" ? "finite number" : type);
  if (typeof config.description !== "string") return "config.description must be a string";
  if (config.enum !== undefined) {
    if (!Array.isArray(config.enum) || config.enum.length === 0) return "config.enum must be a non-empty array";
    for (let i = 0; i < config.enum.length; i++) {
      if (!matches(config.enum[i])) return "config.enum[" + i + "] must be a " + type;
    }
    if (!config.enum.includes(config.default)) return "config.default must be one of config.enum";
  }
  return null;
}

function cfgFilter(config: { [key: string]: unknown }, allowRefs: boolean): CfgCheck {
  const combinator = cfgOneOf(config.combinator, ["and", "or"], "config.combinator", allowRefs);
  if (combinator) return combinator;
  if (!Array.isArray(config.predicates)) return "config.predicates must be an array";
  for (let i = 0; i < config.predicates.length; i++) {
    const field = "config.predicates[" + i + "]";
    const predicate: unknown = config.predicates[i];
    if (!isPlainObject(predicate)) return field + " must be an object";
    const path = cfgPath(predicate.field, field + ".field");
    if (path) return path;
    const op = cfgOneOf(predicate.op, PREDICATE_OPS, field + ".op", allowRefs);
    if (op) return op;
    if (cfgIsRef(predicate.op, allowRefs)) continue;
    const value = predicate.value;
    if (predicate.op === "exists" || predicate.op === "not_exists") continue;
    if (predicate.op === "in") {
      if (!Array.isArray(value)) return field + ".value must be an array for op in";
    } else if (predicate.op === "regex") {
      if (typeof value !== "string") return field + ".value must be a regex pattern string";
    } else if (value === undefined) {
      return field + ".value is required for op " + String(predicate.op);
    }
  }
  return null;
}

function cfgMathExpr(expr: unknown, field: string, depth: number, allowRefs: boolean): CfgCheck {
  if (depth > MAX_MATH_DEPTH) return field + " is nested deeper than " + MAX_MATH_DEPTH + " levels";
  if (!isPlainObject(expr)) return field + " must be an object";
  const op = cfgOneOf(expr.op, MATH_OPS, field + ".op", allowRefs);
  if (op) return op;
  const operands = expr.operands;
  if (!Array.isArray(operands)) return field + ".operands must be an array";
  if (!cfgIsRef(expr.op, allowRefs)) {
    const name = expr.op as string;
    const unary = name === "round" || name === "floor" || name === "ceil" || name === "abs";
    const binary = name === "sub" || name === "div" || name === "mod";
    if (unary && operands.length !== 1) return field + ".operands must have exactly 1 entry for " + name;
    if (binary && operands.length !== 2) return field + ".operands must have exactly 2 entries for " + name;
    if (!unary && !binary && operands.length < 1) return field + ".operands must have at least 1 entry for " + name;
  }
  for (let i = 0; i < operands.length; i++) {
    const at = field + ".operands[" + i + "]";
    const operand: unknown = operands[i];
    if (!isPlainObject(operand)) return at + " must be an object";
    if (operand.kind === "field") {
      const path = cfgPath(operand.path, at + ".path");
      if (path) return path;
    } else if (operand.kind === "literal") {
      const ok =
        (typeof operand.value === "number" && Number.isFinite(operand.value)) || cfgIsRef(operand.value, allowRefs);
      if (!ok) return at + ".value must be a finite number";
    } else if (operand.kind === "expr") {
      const nested = cfgMathExpr(operand.expr, at + ".expr", depth + 1, allowRefs);
      if (nested) return nested;
    } else {
      return at + ".kind must be one of field, literal, expr";
    }
  }
  return null;
}

function cfgTransform(config: { [key: string]: unknown }, allowRefs: boolean): CfgCheck {
  if (!Array.isArray(config.operations)) return "config.operations must be an array";
  for (let i = 0; i < config.operations.length; i++) {
    const field = "config.operations[" + i + "]";
    const op: unknown = config.operations[i];
    if (!isPlainObject(op)) return field + " must be an object";
    let problem: CfgCheck;
    switch (op.op) {
      case "pick":
      case "omit":
        problem = cfgPathList(op.fields, field + ".fields");
        break;
      case "rename":
        problem = cfgPath(op.from, field + ".from") ?? cfgPath(op.to, field + ".to");
        break;
      case "template":
        problem = cfgPath(op.target, field + ".target") ?? cfgString(op.template, field + ".template");
        break;
      case "math":
        problem = cfgPath(op.target, field + ".target") ?? cfgMathExpr(op.expr, field + ".expr", 1, allowRefs);
        break;
      case "lowercase":
      case "uppercase":
      case "parseNumber":
        problem = cfgPath(op.field, field + ".field");
        break;
      case "coalesce":
        problem = cfgPath(op.target, field + ".target") ?? cfgPathList(op.sources, field + ".sources");
        break;
      default:
        problem = field + ".op must be one of " + TRANSFORM_OP_NAMES.join(", ");
    }
    if (problem) return problem;
  }
  return null;
}

function cfgSort(config: { [key: string]: unknown }, allowRefs: boolean): CfgCheck {
  const problem =
    cfgPath(config.field, "config.field") ??
    cfgOneOf(config.direction, ["asc", "desc"], "config.direction", allowRefs);
  if (problem) return problem;
  if (config.slice !== undefined) {
    const sliceProblem = cfgOneOf(config.slice, ["head", "tail"], "config.slice", allowRefs);
    if (sliceProblem) return sliceProblem;
  }
  const limit = config.limit;
  if (limit === undefined || cfgIsRef(limit, allowRefs)) return null;
  return typeof limit === "number" && Number.isInteger(limit) && limit >= 0
    ? null
    : "config.limit must be a non-negative integer";
}

const LIVE_REPO_SEGMENT = /^[A-Za-z0-9_.-]+$/;

function cfgLiveSource(live: unknown): CfgCheck {
  if (live === undefined) return null;
  if (!isPlainObject(live)) return "config.live must be an object";
  if (live.kind !== "github-issues") return 'config.live.kind must be "github-issues"';
  if (typeof live.repo !== "string") return "config.live.repo must be an owner/repo string";
  const parts = live.repo.split("/");
  if (
    parts.length !== 2 ||
    !LIVE_REPO_SEGMENT.test(parts[0] as string) ||
    !LIVE_REPO_SEGMENT.test(parts[1] as string) ||
    parts[0] === "." ||
    parts[0] === ".." ||
    parts[1] === "." ||
    parts[1] === ".."
  ) {
    return "config.live.repo must be a literal owner/repo slug";
  }
  if (live.limit !== undefined) {
    if (typeof live.limit !== "number" || !Number.isInteger(live.limit) || live.limit < 1 || live.limit > 100) {
      return "config.live.limit must be an integer between 1 and 100";
    }
  }
  return null;
}

function cfgGroup(config: { [key: string]: unknown }, allowRefs: boolean): CfgCheck {
  const by = cfgPath(config.by, "config.by");
  if (by) return by;
  if (!Array.isArray(config.aggregations)) return "config.aggregations must be an array";
  for (let i = 0; i < config.aggregations.length; i++) {
    const field = "config.aggregations[" + i + "]";
    const agg: unknown = config.aggregations[i];
    if (!isPlainObject(agg)) return field + " must be an object";
    const problem = cfgPath(agg.as, field + ".as") ?? cfgOneOf(agg.kind, AGG_KINDS, field + ".kind", allowRefs);
    if (problem) return problem;
    if (agg.kind !== "count" && !cfgIsRef(agg.kind, allowRefs)) {
      const path = cfgPath(agg.field, field + ".field");
      if (path) return path + " for kind " + String(agg.kind);
    }
  }
  return null;
}

function cfgOutput(config: { [key: string]: unknown }, allowRefs: boolean): CfgCheck {
  const problem =
    cfgString(config.name, "config.name") ??
    cfgOneOf(config.shape, ["records", "summary"], "config.shape", allowRefs);
  if (problem) return problem;
  if (config.metadata !== undefined && !isPlainObject(config.metadata)) return "config.metadata must be an object";
  return null;
}

/** Validates a node config against its kind's structural schema. */
export function checkNodeConfig(node: PipeNode, allowRefs: boolean): string | null {
  const config: unknown = node.config;
  if (!isPlainObject(config)) return "config must be an object";
  switch (node.kind) {
    case "source": {
      const records = config.records;
      if (!Array.isArray(records)) return "config.records must be an array of JSON objects";
      for (let i = 0; i < records.length; i++) {
        if (!isPlainObject(records[i])) return "config.records[" + i + "] must be a JSON object";
      }
      return cfgLiveSource(config.live);
    }
    case "param":
      return cfgParam(config);
    case "filter":
      return cfgFilter(config, allowRefs);
    case "transform":
      return cfgTransform(config, allowRefs);
    case "dedupe":
      return (
        cfgPath(config.field, "config.field") ?? cfgOneOf(config.keep, ["first", "last"], "config.keep", allowRefs)
      );
    case "sort":
      return cfgSort(config, allowRefs);
    case "group":
      return cfgGroup(config, allowRefs);
    case "union":
      return null;
    case "output":
      return cfgOutput(config, allowRefs);
    default:
      return "unknown node kind";
  }
}
