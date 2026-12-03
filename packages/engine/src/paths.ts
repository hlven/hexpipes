// Field_Path helpers: dot segments, numeric array indices, never mutating.
import type { Json, Record } from "./types.js";
import { assignKey, isPlainObject } from "./json.js";

export function splitPath(path: string): string[] {
  return path.split(".");
}

export function isArrayIndex(segment: string): boolean {
  return /^(0|[1-9][0-9]*)$/.test(segment);
}

/**
 * Reads the value at `path`. Returns `undefined` when any segment is missing
 * (distinct from a stored `null`). Only own properties are followed.
 */
export function getFieldPath(record: Json | undefined, path: string): Json | undefined {
  let current: Json | undefined = record;
  for (const segment of splitPath(path)) {
    if (Array.isArray(current)) {
      if (!isArrayIndex(segment)) return undefined;
      const index = Number(segment);
      if (index >= current.length) return undefined;
      current = current[index];
    } else if (isPlainObject(current)) {
      if (!Object.prototype.hasOwnProperty.call(current, segment)) return undefined;
      current = current[segment];
    } else {
      return undefined;
    }
  }
  return current;
}

function setPathIn(container: Json | undefined, segments: string[], index: number, value: Json): Json {
  if (index === segments.length) return value;
  const segment = segments[index] as string;
  if (Array.isArray(container) && isArrayIndex(segment)) {
    const position = Number(segment);
    const copy: Json[] = container.slice();
    while (copy.length < position) copy.push(null);
    copy[position] = setPathIn(container[position], segments, index + 1, value);
    return copy;
  }
  const copy: { [key: string]: Json } = {};
  if (isPlainObject(container)) {
    for (const key of Object.keys(container)) assignKey(copy, key, container[key] as Json);
  }
  const child = isPlainObject(container) && Object.prototype.hasOwnProperty.call(container, segment)
    ? container[segment]
    : undefined;
  assignKey(copy, segment, setPathIn(child, segments, index + 1, value));
  return copy;
}

/**
 * Returns a new record with `value` written at `path`, creating intermediate
 * objects as needed. The input record is never mutated.
 */
export function setFieldPath(record: Record, path: string, value: Json): Record {
  return setPathIn(record, splitPath(path), 0, value) as Record;
}

function deletePathIn(container: Json, segments: string[], index: number): Json {
  const segment = segments[index] as string;
  const last = index === segments.length - 1;
  if (Array.isArray(container)) {
    if (!isArrayIndex(segment)) return container;
    const position = Number(segment);
    if (position >= container.length) return container;
    if (last) return container.filter((_, i) => i !== position);
    const child = container[position] as Json;
    const next = deletePathIn(child, segments, index + 1);
    if (next === child) return container;
    const copy = container.slice();
    copy[position] = next;
    return copy;
  }
  if (!isPlainObject(container) || !Object.prototype.hasOwnProperty.call(container, segment)) {
    return container;
  }
  const child = container[segment] as Json;
  const next = last ? undefined : deletePathIn(child, segments, index + 1);
  if (!last && next === child) return container;
  const copy: { [key: string]: Json } = {};
  for (const key of Object.keys(container)) {
    if (key === segment) {
      if (next !== undefined) assignKey(copy, key, next);
    } else {
      assignKey(copy, key, container[key] as Json);
    }
  }
  return copy;
}

/** Returns a new record without the value at `path`; unchanged input when absent. */
export function deleteFieldPath(record: Record, path: string): Record {
  return deletePathIn(record, splitPath(path), 0) as Record;
}
