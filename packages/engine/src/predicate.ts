// Structured predicate evaluation and guarded regex compilation. No code evaluation.
import type { Json, Predicate, Record } from "./types.js";
import { asString, cmp, deepEqual } from "./json.js";
import { getFieldPath } from "./paths.js";

export const MAX_REGEX_LENGTH = 256;

export type RegexCompileResult =
  | { ok: true; regex: RegExp }
  | { ok: false; message: string };

/**
 * Compiles a user pattern without flags. Never throws: overlong patterns and
 * syntax errors come back as `{ ok: false, message }`.
 */
export function compileRegexGuarded(pattern: unknown): RegexCompileResult {
  if (typeof pattern !== "string") {
    return { ok: false, message: "Regex pattern must be a string" };
  }
  if (pattern.length > MAX_REGEX_LENGTH) {
    return {
      ok: false,
      message: "Regex pattern is " + pattern.length + " characters; the limit is " + MAX_REGEX_LENGTH,
    };
  }
  try {
    return { ok: true, regex: new RegExp(pattern) };
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : String(error) };
  }
}

/** Per-execution cache of compiled patterns. */
export class RegexCache {
  private readonly compiled = new Map<string, RegExp>();

  /** Returns the compiled pattern; throws only for patterns validation could not see (param-supplied). */
  get(pattern: string): RegExp {
    const cached = this.compiled.get(pattern);
    if (cached) return cached;
    const result = compileRegexGuarded(pattern);
    if (!result.ok) throw new Error("Invalid regex: " + result.message);
    this.compiled.set(pattern, result.regex);
    return result.regex;
  }
}

/** Ordering ops only compare values of the same primitive type. */
function isOrderable(a: Json | undefined, b: Json | undefined): boolean {
  if (a === undefined || b === undefined) return false;
  const ta = typeof a;
  return (ta === "number" || ta === "string" || ta === "boolean") && ta === typeof b;
}

function containsValue(haystack: Json | undefined, needle: Json | undefined): boolean {
  if (Array.isArray(haystack)) return haystack.some((item) => deepEqual(item, needle));
  if (typeof haystack === "string") return haystack.includes(asString(needle));
  return false;
}

export function evaluatePredicate(record: Record, predicate: Predicate, regexCache: RegexCache): boolean {
  const actual = getFieldPath(record, predicate.field);
  const expected = predicate.value;
  switch (predicate.op) {
    case "eq":
      return deepEqual(actual, expected);
    case "neq":
      return !deepEqual(actual, expected);
    case "gt":
      return isOrderable(actual, expected) && cmp(actual as Json, expected as Json) > 0;
    case "gte":
      return isOrderable(actual, expected) && cmp(actual as Json, expected as Json) >= 0;
    case "lt":
      return isOrderable(actual, expected) && cmp(actual as Json, expected as Json) < 0;
    case "lte":
      return isOrderable(actual, expected) && cmp(actual as Json, expected as Json) <= 0;
    case "contains":
      return containsValue(actual, expected);
    case "not_contains":
      return !containsValue(actual, expected);
    case "regex": {
      if (actual === undefined || actual === null || typeof expected !== "string") return false;
      const regex = regexCache.get(expected);
      regex.lastIndex = 0;
      return regex.test(asString(actual));
    }
    case "in":
      return Array.isArray(expected) && expected.some((item) => deepEqual(item, actual));
    case "exists":
      return actual !== undefined;
    case "not_exists":
      return actual === undefined;
    default:
      return false;
  }
}
