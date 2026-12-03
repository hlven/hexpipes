import { describe, expect, it } from "vitest";
import {
  RegexCache,
  buildOutput,
  dedupeRecords,
  evaluatePredicate,
  filterRecords,
  groupRecords,
  sortRecords,
  transformRecords,
  unionRecords,
} from "../src/index.js";
import type { Predicate, Record } from "../src/index.js";
import { ISSUES, deepFreeze } from "./fixtures.js";

const rec: Record = { n: 5, s: "Hello World", tags: ["a", "b"], nested: { v: null }, flag: true };
const test = (p: Predicate, r: Record = rec): boolean => evaluatePredicate(r, p, new RegexCache());

describe("predicates", () => {
  it("eq / neq use deep equality", () => {
    expect(test({ field: "n", op: "eq", value: 5 })).toBe(true);
    expect(test({ field: "tags", op: "eq", value: ["a", "b"] })).toBe(true);
    expect(test({ field: "n", op: "eq", value: "5" })).toBe(false);
    expect(test({ field: "n", op: "neq", value: 6 })).toBe(true);
    expect(test({ field: "missing", op: "eq", value: null })).toBe(false);
    expect(test({ field: "nested.v", op: "eq", value: null })).toBe(true);
  });

  it("ordering ops compare same-type values only", () => {
    expect(test({ field: "n", op: "gt", value: 4 })).toBe(true);
    expect(test({ field: "n", op: "gte", value: 5 })).toBe(true);
    expect(test({ field: "n", op: "lt", value: 5 })).toBe(false);
    expect(test({ field: "n", op: "lte", value: 5 })).toBe(true);
    expect(test({ field: "s", op: "gt", value: "A" })).toBe(true);
    expect(test({ field: "n", op: "gt", value: "4" })).toBe(false);
    expect(test({ field: "missing", op: "lt", value: 100 })).toBe(false);
  });

  it("contains / not_contains handle strings and arrays", () => {
    expect(test({ field: "s", op: "contains", value: "World" })).toBe(true);
    expect(test({ field: "s", op: "contains", value: "world" })).toBe(false);
    expect(test({ field: "tags", op: "contains", value: "b" })).toBe(true);
    expect(test({ field: "tags", op: "not_contains", value: "z" })).toBe(true);
    expect(test({ field: "missing", op: "not_contains", value: "z" })).toBe(true);
  });

  it("regex is stateless across rows", () => {
    const cache = new RegexCache();
    const p: Predicate = { field: "s", op: "regex", value: "^Hel+o" };
    expect(evaluatePredicate(rec, p, cache)).toBe(true);
    expect(evaluatePredicate(rec, p, cache)).toBe(true);
    expect(evaluatePredicate({ s: "nope" }, p, cache)).toBe(false);
    expect(evaluatePredicate({}, p, cache)).toBe(false);
  });

  it("in / exists / not_exists", () => {
    expect(test({ field: "n", op: "in", value: [1, 5] })).toBe(true);
    expect(test({ field: "n", op: "in", value: [1, 2] })).toBe(false);
    expect(test({ field: "nested.v", op: "exists" })).toBe(true);
    expect(test({ field: "nested.w", op: "exists" })).toBe(false);
    expect(test({ field: "nested.w", op: "not_exists" })).toBe(true);
  });
});

describe("filter", () => {
  it("keeps input order under and / or", () => {
    const and = filterRecords(ISSUES, {
      combinator: "and",
      predicates: [
        { field: "state", op: "eq", value: "open" },
        { field: "priority", op: "gte", value: 2 },
      ],
    });
    expect(and.map((r) => r.title)).toEqual(["Crash on start", "Add dark mode (dup)"]);
    const or = filterRecords(ISSUES, {
      combinator: "or",
      predicates: [
        { field: "state", op: "eq", value: "closed" },
        { field: "user.login", op: "eq", value: "cy" },
      ],
    });
    expect(or.map((r) => r.id)).toEqual([3, 4]);
  });
});

describe("transform", () => {
  const input = deepFreeze<Record[]>([{ a: 10, b: 0, name: "Ada", alt: null, fallback: "fb", num: " 42 ", user: { login: "ana" } }]);
  const run = (operations: Parameters<typeof transformRecords>[1]["operations"]): Record =>
    transformRecords(input, { operations })[0] as Record;

  it("math divide-by-zero and non-numeric operands write null", () => {
    expect(run([{ op: "math", target: "r", expr: { op: "div", operands: [{ kind: "field", path: "a" }, { kind: "field", path: "b" }] } }]).r).toBeNull();
    expect(run([{ op: "math", target: "r", expr: { op: "mod", operands: [{ kind: "field", path: "a" }, { kind: "literal", value: 0 }] } }]).r).toBeNull();
    expect(run([{ op: "math", target: "r", expr: { op: "add", operands: [{ kind: "field", path: "name" }, { kind: "literal", value: 1 }] } }]).r).toBeNull();
  });

  it("math evaluates nested structured expressions", () => {
    const out = run([
      {
        op: "math",
        target: "score",
        expr: {
          op: "round",
          operands: [{ kind: "expr", expr: { op: "div", operands: [{ kind: "field", path: "a" }, { kind: "literal", value: 3 }] } }],
        },
      },
      { op: "math", target: "m", expr: { op: "max", operands: [{ kind: "literal", value: 2 }, { kind: "field", path: "a" }] } },
      { op: "math", target: "neg", expr: { op: "abs", operands: [{ kind: "literal", value: -4 }] } },
    ]);
    expect(out.score).toBe(3);
    expect(out.m).toBe(10);
    expect(out.neg).toBe(4);
  });

  it("template substitutes field tokens literally; missing renders empty", () => {
    const out = run([{ op: "template", target: "msg", template: "{{name}} ({{user.login}}) {{missing}}!" }]);
    expect(out.msg).toBe("Ada (ana) !");
    const wired = transformRecords(input, { operations: [{ op: "template", target: "m", template: "top {{limit}}" }] }, { limit: 5 });
    expect(wired[0]?.m).toBe("top 5");
  });

  it("coalesce falls through null and missing values", () => {
    expect(run([{ op: "coalesce", target: "c", sources: ["missing", "alt", "fallback"] }]).c).toBe("fb");
    expect(run([{ op: "coalesce", target: "c", sources: ["missing", "alt"] }]).c).toBeNull();
  });

  it("pick, omit, rename, case, parseNumber apply in order without mutating input", () => {
    const out = run([
      { op: "rename", from: "name", to: "who" },
      { op: "uppercase", field: "who" },
      { op: "parseNumber", field: "num" },
      { op: "omit", fields: ["b"] },
      { op: "pick", fields: ["who", "num", "user.login", "a"] },
    ]);
    expect(out).toEqual({ who: "ADA", num: 42, user: { login: "ana" }, a: 10 });
    expect(run([{ op: "parseNumber", field: "name" }]).name).toBeNull();
    expect(run([{ op: "lowercase", field: "name" }]).name).toBe("ada");
    expect(input[0]?.name).toBe("Ada");
  });
});

describe("dedupe", () => {
  it("keeps first or last occurrence in input position order", () => {
    expect(dedupeRecords(ISSUES, { field: "id", keep: "first" }).map((r) => r.title)).toEqual([
      "Crash on start",
      "Add dark mode",
      "Crash on save",
      "Typo in docs",
    ]);
    expect(dedupeRecords(ISSUES, { field: "id", keep: "last" }).map((r) => r.title)).toEqual([
      "Crash on start",
      "Crash on save",
      "Typo in docs",
      "Add dark mode (dup)",
    ]);
  });

  it("is idempotent", () => {
    const once = dedupeRecords(ISSUES, { field: "user.login", keep: "last" });
    expect(dedupeRecords(once, { field: "user.login", keep: "last" })).toEqual(once);
  });
});

describe("sort", () => {
  const rows: Record[] = [{ k: 2, i: 0 }, { i: 1 }, { k: 1, i: 2 }, { k: null, i: 3 }, { k: 2, i: 4 }];

  it("is stable and puts missing values last in both directions", () => {
    expect(sortRecords(rows, { field: "k", direction: "asc" }).map((r) => r.i)).toEqual([2, 0, 4, 1, 3]);
    expect(sortRecords(rows, { field: "k", direction: "desc" }).map((r) => r.i)).toEqual([0, 4, 2, 1, 3]);
  });

  it("truncates to limit", () => {
    expect(sortRecords(rows, { field: "k", direction: "asc", limit: 2 }).map((r) => r.i)).toEqual([2, 0]);
    expect(sortRecords(rows, { field: "k", direction: "asc", limit: 0 })).toEqual([]);
  });
});

describe("group", () => {
  it("computes every aggregation in first-appearance key order", () => {
    const out = groupRecords(ISSUES, {
      by: "user.login",
      aggregations: [
        { as: "count", kind: "count" },
        { as: "total", kind: "sum", field: "priority" },
        { as: "mean", kind: "avg", field: "priority" },
        { as: "lo", kind: "min", field: "priority" },
        { as: "hi", kind: "max", field: "priority" },
        { as: "firstTitle", kind: "first", field: "title" },
        { as: "ids", kind: "collect", field: "id" },
      ],
    });
    expect(out).toEqual([
      { user: { login: "ana" }, count: 2, total: 8, mean: 4, lo: 3, hi: 5, firstTitle: "Crash on start", ids: [1, 3] },
      { user: { login: "bo" }, count: 2, total: 3, mean: 1.5, lo: 1, hi: 2, firstTitle: "Add dark mode", ids: [2, 2] },
      { user: { login: "cy" }, count: 1, total: 1, mean: 1, lo: 1, hi: 1, firstTitle: "Typo in docs", ids: [4] },
    ]);
  });

  it("avg is null, never NaN, when a group has no numeric values", () => {
    const out = groupRecords([{ g: "x", v: "n/a" }, { g: "x" }], {
      by: "g",
      aggregations: [
        { as: "avg", kind: "avg", field: "v" },
        { as: "sum", kind: "sum", field: "v" },
        { as: "min", kind: "min", field: "w" },
      ],
    });
    expect(out).toEqual([{ g: "x", avg: null, sum: 0, min: null }]);
  });
});

describe("union and output", () => {
  it("union concatenates by ascending edge id", () => {
    const out = unionRecords([
      { edgeId: "e-b", records: [{ v: 2 }] },
      { edgeId: "e-a", records: [{ v: 1 }, { v: 1.5 }] },
    ]);
    expect(out.map((r) => r.v)).toEqual([1, 1.5, 2]);
  });

  it("output builds records and summary shapes", () => {
    const records: Record[] = [{ a: 1 }, { a: 2 }];
    expect(buildOutput(records, { name: "o", shape: "records" })).toEqual(records);
    expect(buildOutput(records, { name: "o", shape: "summary", metadata: { source: "gh" } })).toEqual({
      summary: { name: "o", count: 2, source: "gh" },
      records,
    });
  });
});
