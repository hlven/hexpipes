import type { Json, MathExpr, MathOperand, Record, RecordStream, RuntimeParams, TransformNode, TransformOp } from "../types.js";
import { asString } from "../json.js";
import { deleteFieldPath, getFieldPath, setFieldPath } from "../paths.js";

/** Evaluates a structured math tree. Any non-numeric operand, zero divisor, or non-finite result gives null. */
function evalMathExpr(record: Record, expr: MathExpr): number | null {
  const values: number[] = [];
  for (const operand of expr.operands) {
    const value = evalMathOperand(record, operand);
    if (value === null) return null;
    values.push(value);
  }
  const first = values[0] as number;
  const second = values[1] as number;
  let result: number;
  switch (expr.op) {
    case "add":
      result = values.reduce((a, b) => a + b, 0);
      break;
    case "mul":
      result = values.reduce((a, b) => a * b, 1);
      break;
    case "sub":
      result = first - second;
      break;
    case "div":
      if (second === 0) return null;
      result = first / second;
      break;
    case "mod":
      if (second === 0) return null;
      result = first % second;
      break;
    case "round":
      result = Math.round(first);
      break;
    case "floor":
      result = Math.floor(first);
      break;
    case "ceil":
      result = Math.ceil(first);
      break;
    case "abs":
      result = Math.abs(first);
      break;
    case "min":
      result = Math.min(...values);
      break;
    case "max":
      result = Math.max(...values);
      break;
    default:
      return null;
  }
  if (!Number.isFinite(result)) return null;
  // Normalize -0 so serialized output is stable ("0", never "-0" via Object.is checks).
  return result === 0 ? 0 : result;
}

function evalMathOperand(record: Record, operand: MathOperand): number | null {
  if (operand.kind === "literal") return operand.value;
  if (operand.kind === "expr") return evalMathExpr(record, operand.expr);
  const value = getFieldPath(record, operand.path);
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/**
 * Substitutes `{{field.path}}` tokens with record values rendered as strings.
 * When a field is missing and a param wired into the node has that name, the
 * param value is used. Missing tokens render as "". Literal substitution only.
 */
function renderTemplate(record: Record, template: string, wired: RuntimeParams): string {
  return template.replace(/\{\{\s*([^{}]+?)\s*\}\}/g, (_token: string, path: string) => {
    const value = getFieldPath(record, path);
    if (value !== undefined) return asString(value);
    if (Object.prototype.hasOwnProperty.call(wired, path)) return String(wired[path]);
    return "";
  });
}

function parseNumberValue(value: Json | undefined): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value !== "string" || value.trim() === "") return null;
  const parsed = Number(value.trim());
  return Number.isFinite(parsed) ? parsed : null;
}

function applyTransformOp(record: Record, op: TransformOp, wired: RuntimeParams): Record {
  switch (op.op) {
    case "pick": {
      let out: Record = {};
      for (const path of op.fields) {
        const value = getFieldPath(record, path);
        if (value !== undefined) out = setFieldPath(out, path, value);
      }
      return out;
    }
    case "omit":
      return op.fields.reduce((acc, path) => deleteFieldPath(acc, path), record);
    case "rename": {
      const value = getFieldPath(record, op.from);
      if (value === undefined || op.from === op.to) return record;
      return setFieldPath(deleteFieldPath(record, op.from), op.to, value);
    }
    case "template":
      return setFieldPath(record, op.target, renderTemplate(record, op.template, wired));
    case "math":
      return setFieldPath(record, op.target, evalMathExpr(record, op.expr));
    case "lowercase":
    case "uppercase": {
      const value = getFieldPath(record, op.field);
      if (typeof value !== "string") return record;
      return setFieldPath(record, op.field, op.op === "lowercase" ? value.toLowerCase() : value.toUpperCase());
    }
    case "coalesce": {
      for (const path of op.sources) {
        const value = getFieldPath(record, path);
        if (value !== undefined && value !== null) return setFieldPath(record, op.target, value);
      }
      return setFieldPath(record, op.target, null);
    }
    case "parseNumber":
      return setFieldPath(record, op.field, parseNumberValue(getFieldPath(record, op.field)));
    default:
      return record;
  }
}

/** One output record per input record, operations applied in declared order. */
export function transformRecords(
  records: RecordStream,
  config: TransformNode["config"],
  wired: RuntimeParams = {},
): RecordStream {
  return records.map((record) => config.operations.reduce((acc, op) => applyTransformOp(acc, op, wired), record));
}
