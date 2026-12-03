import { describe, expect, it } from "vitest";
import { executePipe, runPipe } from "../src/index.js";
import type { PipeGraph, PipeNode } from "../src/index.js";
import { ISSUES, deepFreeze, edge, graphOf, triageGraph } from "./fixtures.js";

describe("executePipe", () => {
  it("runs the triage pipe with defaults and fills every trace", () => {
    const result = executePipe(triageGraph());
    expect(result.errors).toEqual([]);
    expect(result.order).toEqual(["p-limit", "p-state", "src", "filter-1", "dedupe-1", "sort-1", "out"]);
    expect(result.output).toEqual({
      summary: { name: "triage", count: 3, state: "open" },
      records: [ISSUES[0], ISSUES[1], ISSUES[3]],
    });
    expect(Object.keys(result.nodeTraces).sort()).toEqual(["dedupe-1", "filter-1", "out", "p-limit", "p-state", "sort-1", "src"]);
    const filter = result.nodeTraces["filter-1"];
    expect(filter).toMatchObject({ inCount: 5, outCount: 4, droppedCount: 1 });
    expect(filter?.durationMs).toBeGreaterThanOrEqual(0);
    expect(result.nodeTraces["dedupe-1"]).toMatchObject({ inCount: 4, outCount: 3, droppedCount: 1 });
    expect(result.nodeTraces["src"]).toMatchObject({ inCount: 0, outCount: 5, sampleIn: [] });
  });

  it("edge traces match the streams they carry", () => {
    const result = executePipe(triageGraph());
    for (const e of triageGraph().edges) {
      const trace = result.edgeTraces[e.id];
      expect(trace?.records).toEqual(result.nodeTraces[e.source]?.records);
      expect(trace?.recordCount).toBe(trace?.records.length);
    }
  });

  it("caps samples at SAMPLE_SIZE", () => {
    const many = Array.from({ length: 12 }, (_, i) => ({ i }));
    const g = graphOf(
      [{ id: "s", kind: "source", config: { records: many } }, { id: "o", kind: "output", config: { name: "o", shape: "records" } }],
      [edge("e", "s", "o")],
    );
    const trace = executePipe(g).nodeTraces["o"];
    expect(trace?.sampleIn).toHaveLength(5);
    expect(trace?.sampleOut).toHaveLength(5);
    expect(trace?.records).toHaveLength(12);
  });

  it("applies runtime params with typed whole-token substitution", () => {
    const result = executePipe(triageGraph(), { state: "closed", limit: 1 });
    expect(result.output).toEqual({ summary: { name: "triage", count: 1, state: "closed" }, records: [ISSUES[2]] });
  });

  it("returns PARAM_TYPE_MISMATCH and PARAM_ENUM_MISMATCH naming the parameter", () => {
    const typeErr = executePipe(triageGraph(), { limit: "ten" as unknown as number });
    expect(typeErr.output).toBeNull();
    expect(typeErr.errors).toEqual([expect.objectContaining({ code: "PARAM_TYPE_MISMATCH" })]);
    expect(typeErr.errors[0]?.message).toContain("\"limit\"");
    const enumErr = executePipe(triageGraph(), { state: "merged" });
    expect(enumErr.errors).toEqual([expect.objectContaining({ code: "PARAM_ENUM_MISMATCH" })]);
    expect(enumErr.errors[0]?.message).toContain("\"state\"");
  });

  it("returns the cycle error with null output and empty traces", () => {
    const g = triageGraph();
    const cyclic: PipeGraph = { ...g, edges: [...g.edges, edge("back", "sort-1", "dedupe-1")] };
    const result = executePipe(cyclic);
    expect(result.output).toBeNull();
    expect(result.order).toEqual([]);
    expect(result.nodeTraces).toEqual({});
    expect(result.edgeTraces).toEqual({});
    expect(result.errors).toContainEqual(
      expect.objectContaining({ code: "CYCLE_DETECTED", cyclePath: ["dedupe-1", "sort-1", "dedupe-1"] }),
    );
  });

  it("makes wired param values available to the target node by name", () => {
    const g = graphOf(
      [
        { id: "s", kind: "source", config: { records: [{ t: "a" }] } },
        { id: "p", kind: "param", config: { name: "who", type: "string", default: "ana", description: "" } },
        { id: "t", kind: "transform", config: { operations: [{ op: "template", target: "msg", template: "{{t}} for {{who}}" }] } },
        { id: "o", kind: "output", config: { name: "o", shape: "records" } },
      ],
      [edge("e1", "s", "t"), edge("e2", "p", "t"), edge("e3", "t", "o")],
    );
    const result = executePipe(g, { who: "bo" });
    expect(result.output).toEqual([{ t: "a", msg: "a for bo" }]);
    expect(result.nodeTraces["t"]).toMatchObject({ inCount: 1, outCount: 1 });
    expect(result.edgeTraces["e2"]).toEqual({ edgeId: "e2", recordCount: 0, records: [] });
  });

  it("converts a node failure to NODE_RUNTIME_ERROR and keeps earlier traces", () => {
    const g = graphOf(
      [
        { id: "a-src", kind: "source", config: { records: [{ s: "x" }] } },
        { id: "p", kind: "param", config: { name: "pattern", type: "string", default: "(", description: "" } },
        {
          id: "b-filter",
          kind: "filter",
          config: { combinator: "and", predicates: [{ field: "s", op: "regex", value: "{{pattern}}" }] },
        },
        { id: "c-out", kind: "output", config: { name: "o", shape: "records" } },
      ],
      [edge("e1", "a-src", "b-filter"), edge("e2", "b-filter", "c-out")],
    );
    const result = executePipe(g);
    expect(result.output).toBeNull();
    expect(result.errors).toEqual([expect.objectContaining({ code: "NODE_RUNTIME_ERROR", nodeId: "b-filter" })]);
    // Kahn order is a-src, b-filter, c-out, p: only a-src completed before the failure.
    expect(result.order).toEqual(["a-src"]);
    expect(Object.keys(result.nodeTraces)).toEqual(["a-src"]);
    expect(result.edgeTraces["e1"]?.recordCount).toBe(1);
    expect(result.edgeTraces["e2"]).toBeUndefined();
  });

  it("rejects an interpolated value that breaks the node schema", () => {
    const g = triageGraph();
    const nodes = g.nodes.map((n): PipeNode =>
      n.id === "p-limit" ? { id: "p-limit", kind: "param", config: { name: "limit", type: "number", default: -1, description: "" } } : n,
    );
    const result = executePipe({ ...g, nodes });
    expect(result.errors).toEqual([expect.objectContaining({ code: "NODE_RUNTIME_ERROR", nodeId: "sort-1" })]);
    expect(result.errors[0]?.message).toContain("config.limit");
  });

  it("never mutates a deep-frozen input graph", () => {
    const g = deepFreeze(triageGraph());
    expect(() => executePipe(g, { limit: 2 })).not.toThrow();
    const transformGraph = deepFreeze(
      graphOf(
        [
          { id: "s", kind: "source", config: { records: [{ a: { b: 1 }, c: "X" }] } },
          {
            id: "t",
            kind: "transform",
            config: { operations: [{ op: "lowercase", field: "c" }, { op: "rename", from: "a.b", to: "z" }, { op: "omit", fields: ["a"] }] },
          },
          { id: "o", kind: "output", config: { name: "o", shape: "records" } },
        ],
        [edge("e1", "s", "t"), edge("e2", "t", "o")],
      ),
    );
    const result = executePipe(transformGraph);
    expect(result.output).toEqual([{ c: "x", z: 1 }]);
  });

  it("is deterministic across runs and array permutations (durationMs aside)", () => {
    const g = triageGraph();
    const shuffled: PipeGraph = { ...g, nodes: [...g.nodes].reverse(), edges: [g.edges[2], g.edges[0], g.edges[3], g.edges[1]] as PipeGraph["edges"] };
    const a = executePipe(g, { limit: 2 });
    const b = executePipe(shuffled, { limit: 2 });
    expect(b.output).toEqual(a.output);
    expect(b.order).toEqual(a.order);
    expect(executePipe(g, { limit: 2 }).output).toEqual(a.output);
  });

  it("runPipe without a clock reports durationMs 0 and matches executePipe output", () => {
    const pure = runPipe(triageGraph(), { limit: 2 });
    expect(Object.values(pure.nodeTraces).every((t) => t.durationMs === 0)).toBe(true);
    expect(pure.output).toEqual(executePipe(triageGraph(), { limit: 2 }).output);
  });
});
