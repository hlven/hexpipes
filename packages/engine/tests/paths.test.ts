import { describe, expect, it } from "vitest";
import { cmp, deepEqual, deleteFieldPath, getFieldPath, hashJson, setFieldPath, stableStringify } from "../src/index.js";
import type { Record } from "../src/index.js";
import { deepFreeze } from "./fixtures.js";

describe("getFieldPath", () => {
  const rec: Record = { user: { login: "ana", tags: ["a", "b"] }, labels: [{ name: "bug" }, { name: "ui" }], gone: null };

  it("walks nested objects and numeric array indices", () => {
    expect(getFieldPath(rec, "user.login")).toBe("ana");
    expect(getFieldPath(rec, "labels.0.name")).toBe("bug");
    expect(getFieldPath(rec, "labels.1.name")).toBe("ui");
    expect(getFieldPath(rec, "user.tags.1")).toBe("b");
  });

  it("distinguishes missing (undefined) from stored null", () => {
    expect(getFieldPath(rec, "gone")).toBeNull();
    expect(getFieldPath(rec, "nope")).toBeUndefined();
    expect(getFieldPath(rec, "labels.5.name")).toBeUndefined();
    expect(getFieldPath(rec, "labels.x")).toBeUndefined();
    expect(getFieldPath(rec, "gone.deeper")).toBeUndefined();
  });

  it("follows own properties only", () => {
    expect(getFieldPath(rec, "__proto__")).toBeUndefined();
    expect(getFieldPath(rec, "user.constructor")).toBeUndefined();
  });
});

describe("setFieldPath / deleteFieldPath", () => {
  it("creates intermediates and never mutates the input", () => {
    const input = deepFreeze<Record>({ a: { b: 1 }, list: [1, 2] });
    const out = setFieldPath(input, "a.c.d", "x");
    expect(out).toEqual({ a: { b: 1, c: { d: "x" } }, list: [1, 2] });
    expect(input).toEqual({ a: { b: 1 }, list: [1, 2] });
    expect(setFieldPath(input, "list.1", 9)).toEqual({ a: { b: 1 }, list: [1, 9] });
  });

  it("writes __proto__ as a plain own key", () => {
    const out = setFieldPath({}, "__proto__", 1);
    expect(Object.getPrototypeOf(out)).toBe(Object.prototype);
    expect(Object.keys(out)).toEqual(["__proto__"]);
  });

  it("deletes nested paths immutably and returns the input when absent", () => {
    const input = deepFreeze<Record>({ a: { b: 1, c: 2 }, l: ["x", "y"] });
    expect(deleteFieldPath(input, "a.b")).toEqual({ a: { c: 2 }, l: ["x", "y"] });
    expect(deleteFieldPath(input, "l.0")).toEqual({ a: { b: 1, c: 2 }, l: ["y"] });
    expect(deleteFieldPath(input, "a.zzz")).toBe(input);
  });
});

describe("json helpers", () => {
  it("deepEqual compares object keys as sets and arrays in order", () => {
    expect(deepEqual({ a: 1, b: [1, 2] }, { b: [1, 2], a: 1 })).toBe(true);
    expect(deepEqual([1, 2], [2, 1])).toBe(false);
    expect(deepEqual({ a: 1 }, { a: 1, b: undefined })).toBe(true);
    expect(deepEqual(null, undefined)).toBe(false);
    expect(deepEqual({ a: null }, {})).toBe(false);
  });

  it("stableStringify sorts keys and hashJson is key-order independent", () => {
    expect(stableStringify({ b: 1, a: [true, null] })).toBe('{"a":[true,null],"b":1}');
    expect(hashJson({ a: 1, b: 2 })).toBe(hashJson({ b: 2, a: 1 }));
    expect(hashJson({ a: 1 })).not.toBe(hashJson({ a: 2 }));
    expect(hashJson([])).toMatch(/^fnv1a32:[0-9a-f]{8}$/);
  });

  it("cmp is a total order across types", () => {
    expect(cmp(null, false)).toBeLessThan(0);
    expect(cmp(true, 0)).toBeLessThan(0);
    expect(cmp(10, "1")).toBeLessThan(0);
    expect(cmp("B", "a")).toBeLessThan(0);
    expect(cmp(2, 10)).toBeLessThan(0);
    expect(cmp({ a: 1 }, { a: 1 })).toBe(0);
  });
});
