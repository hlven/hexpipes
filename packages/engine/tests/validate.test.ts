import { describe, expect, it } from "vitest";
import { detectCycle, kahnSort, validateGraph } from "../src/index.js";
import type { PipeGraph, PipeNode, ValidationError } from "../src/index.js";
import { edge, graphOf, triageGraph } from "./fixtures.js";

const src = (id: string): PipeNode => ({ id, kind: "source", config: { records: [{ a: 1 }] } });
const out = (id = "out"): PipeNode => ({ id, kind: "output", config: { name: "o", shape: "records" } });
const pass = (id: string): PipeNode => ({ id, kind: "filter", config: { combinator: "and", predicates: [] } });
const codes = (errors: ValidationError[]): string[] => errors.map((e) => e.code);

describe("validateGraph structural rules", () => {
  it("accepts a valid graph with zero errors", () => {
    expect(validateGraph(triageGraph())).toEqual([]);
  });

  it("UNKNOWN_NODE_KIND", () => {
    const bad = { id: "x", kind: "teleport", config: {} } as unknown as PipeNode;
    const errors = validateGraph(graphOf([src("s"), bad, out()], [edge("e1", "s", "out")]));
    expect(errors).toContainEqual(expect.objectContaining({ code: "UNKNOWN_NODE_KIND", nodeId: "x" }));
  });

  it("DUPLICATE_NODE_ID and DUPLICATE_EDGE_ID", () => {
    const errors = validateGraph(
      graphOf([src("s"), src("s"), out()], [edge("e1", "s", "out"), edge("e1", "s", "out")]),
    );
    expect(errors).toContainEqual(expect.objectContaining({ code: "DUPLICATE_NODE_ID", nodeId: "s" }));
    expect(errors).toContainEqual(expect.objectContaining({ code: "DUPLICATE_EDGE_ID", edgeId: "e1" }));
  });

  it("DANGLING_EDGE", () => {
    const errors = validateGraph(graphOf([src("s"), out()], [edge("e1", "s", "out"), edge("e2", "ghost", "out")]));
    expect(errors).toContainEqual(expect.objectContaining({ code: "DANGLING_EDGE", edgeId: "e2" }));
  });

  it("OUTPUT_COUNT for zero and for two outputs", () => {
    expect(codes(validateGraph(graphOf([src("s")], [])))).toContain("OUTPUT_COUNT");
    const two = graphOf([src("s"), out("o1"), out("o2")], [edge("e1", "s", "o1"), edge("e2", "s", "o2")]);
    expect(codes(validateGraph(two))).toContain("OUTPUT_COUNT");
  });

  it("INVALID_INPUT_PORT for edges into source or param", () => {
    const p: PipeNode = { id: "p", kind: "param", config: { name: "n", type: "number", default: 1, description: "" } };
    const errors = validateGraph(
      graphOf([src("s"), src("t"), p, out()], [edge("e1", "s", "out"), edge("e2", "s", "t"), edge("e3", "s", "p")]),
    );
    expect(errors).toContainEqual(expect.objectContaining({ code: "INVALID_INPUT_PORT", edgeId: "e2" }));
    expect(errors).toContainEqual(expect.objectContaining({ code: "INVALID_INPUT_PORT", edgeId: "e3" }));
  });

  it("INPUT_ARITY for zero or two record inputs; param edges do not count", () => {
    const p: PipeNode = { id: "p", kind: "param", config: { name: "n", type: "number", default: 1, description: "" } };
    const errors = validateGraph(
      graphOf(
        [src("a"), src("b"), pass("f"), pass("g"), p, out()],
        [edge("e1", "a", "f"), edge("e2", "b", "f"), edge("e3", "p", "g"), edge("e4", "f", "out")],
      ),
    );
    expect(errors).toContainEqual(expect.objectContaining({ code: "INPUT_ARITY", nodeId: "f" }));
    expect(errors).toContainEqual(expect.objectContaining({ code: "INPUT_ARITY", nodeId: "g" }));
  });

  it("INVALID_CONFIG names the failing field", () => {
    const badSort: PipeNode = { id: "s1", kind: "sort", config: { field: "a", direction: "sideways" as "asc" } };
    const errors = validateGraph(graphOf([src("s"), badSort, out()], [edge("e1", "s", "s1"), edge("e2", "s1", "out")]));
    const err = errors.find((e) => e.code === "INVALID_CONFIG");
    expect(err?.nodeId).toBe("s1");
    expect(err?.message).toContain("config.direction");
  });

  it("INVALID_CONFIG when source.records is not an array of objects", () => {
    const bad = { id: "s", kind: "source", config: { records: [1, 2] } } as unknown as PipeNode;
    const errors = validateGraph(graphOf([bad, out()], [edge("e1", "s", "out")]));
    expect(errors).toContainEqual(expect.objectContaining({ code: "INVALID_CONFIG", nodeId: "s" }));
    expect(errors[0]?.message).toContain("config.records[0]");
  });

  it("INVALID_CONFIG for a param default outside its enum", () => {
    const p: PipeNode = {
      id: "p",
      kind: "param",
      config: { name: "x", type: "string", default: "z", description: "", enum: ["a", "b"] },
    };
    const errors = validateGraph(graphOf([src("s"), p, out()], [edge("e1", "s", "out")]));
    expect(errors).toEqual([expect.objectContaining({ code: "INVALID_CONFIG", nodeId: "p" })]);
  });

  it("DUPLICATE_PARAM_NAME", () => {
    const p = (id: string): PipeNode => ({ id, kind: "param", config: { name: "n", type: "number", default: 1, description: "" } });
    const errors = validateGraph(graphOf([src("s"), p("p1"), p("p2"), out()], [edge("e1", "s", "out")]));
    expect(codes(errors)).toEqual(["DUPLICATE_PARAM_NAME"]);
  });

  it("UNKNOWN_PARAM names the reference and node", () => {
    const f: PipeNode = {
      id: "f",
      kind: "filter",
      config: { combinator: "and", predicates: [{ field: "a", op: "eq", value: "{{missing}}" }] },
    };
    const errors = validateGraph(graphOf([src("s"), f, out()], [edge("e1", "s", "f"), edge("e2", "f", "out")]));
    expect(errors).toEqual([expect.objectContaining({ code: "UNKNOWN_PARAM", nodeId: "f" })]);
    expect(errors[0]?.message).toContain("{{missing}}");
  });

  it("does not treat template field tokens or source data as param references", () => {
    const t: PipeNode = { id: "t", kind: "transform", config: { operations: [{ op: "template", target: "x", template: "{{title}}" }] } };
    const s: PipeNode = { id: "s", kind: "source", config: { records: [{ body: "{{not_a_param}}" }] } };
    expect(validateGraph(graphOf([s, t, out()], [edge("e1", "s", "t"), edge("e2", "t", "out")]))).toEqual([]);
  });

  it("INVALID_REGEX for bad syntax and for patterns over 256 characters, without throwing", () => {
    const rx = (id: string, pattern: string): PipeNode => ({
      id,
      kind: "filter",
      config: { combinator: "and", predicates: [{ field: "a", op: "regex", value: pattern }] },
    });
    const g = graphOf(
      [src("s"), rx("f1", "(unclosed"), rx("f2", "a".repeat(257)), out()],
      [edge("e1", "s", "f1"), edge("e2", "f1", "f2"), edge("e3", "f2", "out")],
    );
    const errors = validateGraph(g).filter((e) => e.code === "INVALID_REGEX");
    expect(errors.map((e) => e.nodeId)).toEqual(["f1", "f2"]);
    expect(errors[0]?.message.length).toBeGreaterThan(0);
  });

  it("rejects malformed graph shapes without throwing", () => {
    expect(codes(validateGraph(null as unknown as PipeGraph))).toEqual(["INVALID_CONFIG"]);
    expect(codes(validateGraph({ version: 1, id: "x", nodes: "no" } as unknown as PipeGraph))).toEqual(["INVALID_CONFIG"]);
    expect(codes(validateGraph(graphOf([src("s"), out()], [edge("e1", "s", "out")], "../evil")))).toEqual(["INVALID_CONFIG"]);
  });
});

describe("cycle detection", () => {
  it("reports a self-loop as [x, x]", () => {
    const g = graphOf([src("s"), pass("f"), out()], [edge("e1", "s", "f"), edge("e2", "f", "f"), edge("e3", "f", "out")]);
    const cycle = validateGraph(g).find((e) => e.code === "CYCLE_DETECTED");
    expect(cycle?.cyclePath).toEqual(["f", "f"]);
    expect(cycle?.message).toBe("Cycle detected: f -> f");
  });

  it("reports a two-node cycle with the exact message", () => {
    const g = graphOf(
      [src("s"), { id: "a", kind: "union", config: {} }, pass("b"), out()],
      [edge("e1", "s", "a"), edge("e2", "a", "b"), edge("e3", "b", "a"), edge("e4", "b", "out")],
    );
    const cycle = validateGraph(g).find((e) => e.code === "CYCLE_DETECTED");
    expect(cycle?.cyclePath).toEqual(["a", "b", "a"]);
    expect(cycle?.message).toBe("Cycle detected: a -> b -> a");
  });

  it("picks the same canonical cycle for every ordering of nodes and edges", () => {
    const ids = ["a", "b", "c", "d", "e"];
    const nodes: PipeNode[] = ids.map((id) => ({ id, kind: "union", config: {} }));
    const edges = [
      edge("x1", "a", "c"),
      edge("x2", "c", "d"),
      edge("x3", "d", "a"),
      edge("x4", "c", "b"),
      edge("x5", "b", "a"),
      edge("x6", "d", "e"),
      edge("x7", "e", "d"),
    ];
    const forward = detectCycle(graphOf(nodes, edges));
    const reversed = detectCycle(graphOf(nodes.slice().reverse(), edges.slice().reverse()));
    expect(forward).toEqual(["a", "c", "b", "a"]);
    expect(reversed).toEqual(forward);
  });

  it("returns a closed path whose consecutive pairs are edges for a deep cycle", () => {
    const ids = ["n1", "n2", "n3", "n4", "n5", "n6"];
    const nodes: PipeNode[] = ids.map((id) => ({ id, kind: "union", config: {} }));
    const edges = ids.slice(1).map((id, i) => edge("e" + i, ids[i] as string, id));
    edges.push(edge("back", "n6", "n2"));
    const path = detectCycle(graphOf(nodes, edges)) as string[];
    expect(path).toEqual(["n2", "n3", "n4", "n5", "n6", "n2"]);
    const pairs = new Set(edges.map((e) => e.source + ">" + e.target));
    for (let i = 0; i + 1 < path.length; i++) expect(pairs.has(path[i] + ">" + path[i + 1])).toBe(true);
  });

  it("returns null for a DAG", () => {
    expect(detectCycle(triageGraph())).toBeNull();
  });
});

describe("kahnSort", () => {
  it("breaks ties by lexicographic node id regardless of array order", () => {
    const g = triageGraph();
    const expected = ["p-limit", "p-state", "src", "filter-1", "dedupe-1", "sort-1", "out"];
    expect(kahnSort(g)).toEqual(expected);
    expect(kahnSort({ ...g, nodes: g.nodes.slice().reverse(), edges: g.edges.slice().reverse() })).toEqual(expected);
  });
});
